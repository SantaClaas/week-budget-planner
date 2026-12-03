//! A connection to another node, and the streams on it: what the app sends and receives bytes on.

use std::cell::RefCell;

use iroh::endpoint::{RecvStream, SendStream};
use n0_future::time::{self, Duration};
use wasm_bindgen::prelude::wasm_bindgen;

use crate::failure::{Failure, RunWithin, Type};
use crate::frame;

/// The most bytes one read takes from a stream while a frame arrives.
const CHUNK_LENGTH: usize = 64 * 1024;

/// A connection to another node, through the relay, for one protocol.
#[wasm_bindgen]
pub struct Connection(iroh::endpoint::Connection);

impl Connection {
    pub(crate) const fn new(connection: iroh::endpoint::Connection) -> Self {
        Self(connection)
    }
}

#[wasm_bindgen]
impl Connection {
    /// The other node's id, which the transport proved when the connection opened.
    #[wasm_bindgen(getter, js_name = remoteId)]
    #[must_use]
    pub fn remote_id(&self) -> String {
        self.0.remote_id().to_string()
    }

    /// Opens a stream that both sides send on.
    ///
    /// * `timeout` - The deadline in milliseconds.
    ///
    /// # Errors
    ///
    /// [`Type::Timeout`], or [`Type::Closed`] when the connection is closed.
    pub async fn open(&self, timeout: u32) -> Result<Stream, Failure> {
        let (send, receive) = self
            .0
            .open_bi()
            .run_within(Duration::from_millis(timeout.into()), Type::Closed)
            .await?;
        Ok(Stream::new(send, receive))
    }

    /// Waits for the other side to open a stream, which it does by sending on it.
    ///
    /// * `timeout` - The deadline in milliseconds.
    ///
    /// # Errors
    ///
    /// [`Type::Timeout`], or [`Type::Closed`] when the connection is closed.
    pub async fn accept(&self, timeout: u32) -> Result<Stream, Failure> {
        let (send, receive) = self
            .0
            .accept_bi()
            .run_within(Duration::from_millis(timeout.into()), Type::Closed)
            .await?;
        Ok(Stream::new(send, receive))
    }

    /// Closes the connection and every stream on it, without waiting for the other side.
    pub fn close(&self) {
        self.0.close(0_u32.into(), b"closed");
    }
}

/// One direction of a stream, lent to the one call that uses it. A call holds its direction across
/// its waits, and JavaScript may call the other direction meanwhile, which a `&mut self` method
/// would refuse ("recursive use of an object"): so the methods take `&self`, and each direction is
/// taken out for the call and put back after it.
struct Direction<Half>(RefCell<Option<Half>>);

impl<Half> Direction<Half> {
    const fn new(half: Half) -> Self {
        Self(RefCell::new(Some(half)))
    }

    /// Runs `work` with this direction, which no other call can use until it's done.
    ///
    /// # Errors
    ///
    /// [`Type::Invalid`] when another call is using it, or what `work` gives back.
    async fn lend<Value>(
        &self,
        work: impl AsyncFnOnce(&mut Half) -> Result<Value, Failure>,
    ) -> Result<Value, Failure> {
        let mut half = self.0.borrow_mut().take().ok_or_else(|| {
            Failure::new(
                Type::Invalid,
                "another call is using this direction of the stream",
            )
        })?;
        let outcome = work(&mut half).await;
        *self.0.borrow_mut() = Some(half);
        outcome
    }
}

/// The receiving direction, with what arrived and isn't a whole frame yet. That outlives a
/// `receive_frame` that timed out, so the next one goes on where it stopped.
struct Receiving {
    stream: RecvStream,
    received: Vec<u8>,
}

impl Receiving {
    /// Reads until a whole frame has arrived. Each read either gives its bytes or gives none, so
    /// stopping it at any point keeps everything that arrived.
    async fn read_frame(&mut self, limit: usize) -> Result<Option<Vec<u8>>, Failure> {
        loop {
            if let Some(bytes) = frame::take(&mut self.received, limit)
                .map_err(|error| Failure::new(Type::Invalid, error))?
            {
                return Ok(Some(bytes));
            }

            let chunk = self
                .stream
                .read_chunk(CHUNK_LENGTH)
                .await
                .map_err(|error| Failure::new(Type::Closed, error))?;
            if let Some(chunk) = chunk {
                self.received.extend_from_slice(&chunk);
                continue;
            }

            // The other side finished: between frames, or in the middle of one.
            if self.received.is_empty() {
                return Ok(None);
            }

            let length = self.received.len();
            return Err(Failure::new(
                Type::Closed,
                format!("the stream finished in the middle of a frame, after {length} bytes"),
            ));
        }
    }
}

/// A stream on a connection: bytes go both ways, in order. One call can send while another
/// receives.
#[wasm_bindgen]
pub struct Stream {
    send: Direction<SendStream>,
    receive: Direction<Receiving>,
}

impl Stream {
    const fn new(send: SendStream, receive: RecvStream) -> Self {
        Self {
            send: Direction::new(send),
            receive: Direction::new(Receiving {
                stream: receive,
                received: Vec::new(),
            }),
        }
    }
}

#[wasm_bindgen]
impl Stream {
    /// Sends bytes, waiting until the stream has taken them all.
    ///
    /// * `timeout` - The deadline in milliseconds.
    ///
    /// # Errors
    ///
    /// [`Type::Timeout`], [`Type::Closed`] when the stream or its connection is closed, or
    /// [`Type::Invalid`] while another call sends.
    pub async fn send(&self, bytes: &[u8], timeout: u32) -> Result<(), Failure> {
        let deadline = Duration::from_millis(timeout.into());
        self.send
            .lend(async |send| {
                send.write_all(bytes)
                    .run_within(deadline, Type::Closed)
                    .await
            })
            .await
    }

    /// Sends one frame: the bytes after their length, so the other side's
    /// [`Stream::receive_frame`] gets them whole.
    ///
    /// * `timeout` - The deadline in milliseconds.
    ///
    /// # Errors
    ///
    /// [`Type::Invalid`] for more bytes than a frame holds or while another call sends,
    /// [`Type::Timeout`], or [`Type::Closed`] when the stream or its connection is closed.
    #[wasm_bindgen(js_name = sendFrame)]
    pub async fn send_frame(&self, bytes: &[u8], timeout: u32) -> Result<(), Failure> {
        let frame = frame::encode(bytes).map_err(|error| Failure::new(Type::Invalid, error))?;
        self.send(&frame, timeout).await
    }

    /// The next frame's bytes, or none once the other side finished between frames. A deadline
    /// that passes keeps what arrived, and the next call goes on from there.
    ///
    /// * `limit` - The most bytes a frame may hold.
    /// * `timeout` - The deadline in milliseconds.
    ///
    /// # Errors
    ///
    /// [`Type::Invalid`] for a frame longer than `limit` or while another call receives,
    /// [`Type::Timeout`], or [`Type::Closed`] when the stream or its connection is closed, or
    /// finished in the middle of a frame.
    #[wasm_bindgen(js_name = receiveFrame)]
    pub async fn receive_frame(
        &self,
        limit: u32,
        timeout: u32,
    ) -> Result<Option<Vec<u8>>, Failure> {
        let limit = usize::try_from(limit).unwrap_or(usize::MAX);
        let deadline = Duration::from_millis(timeout.into());
        self.receive
            .lend(async |receiving| {
                time::timeout(deadline, receiving.read_frame(limit))
                    .await
                    .map_err(|_| {
                        Failure::new(Type::Timeout, format!("no frame within {deadline:?}"))
                    })?
            })
            .await
    }

    /// Tells the other side that nothing more comes on this stream. What was sent is still
    /// delivered.
    ///
    /// # Errors
    ///
    /// [`Type::Closed`] when the stream was finished or closed already, or [`Type::Invalid`] while
    /// a call sends.
    pub fn finish(&self) -> Result<(), Failure> {
        let mut send = self.send.0.borrow_mut();
        let send = send
            .as_mut()
            .ok_or_else(|| Failure::new(Type::Invalid, "another call is sending on the stream"))?;
        send.finish()
            .map_err(|error| Failure::new(Type::Closed, error))
    }

    /// The next bytes the other side sent, at most `limit` of them, or none once it finished.
    ///
    /// * `timeout` - The deadline in milliseconds.
    ///
    /// # Errors
    ///
    /// [`Type::Timeout`], [`Type::Closed`] when the stream or its connection is closed, or
    /// [`Type::Invalid`] while another call receives.
    pub async fn receive(&self, limit: u32, timeout: u32) -> Result<Option<Vec<u8>>, Failure> {
        let limit = usize::try_from(limit).unwrap_or(usize::MAX);
        let deadline = Duration::from_millis(timeout.into());
        let chunk = self
            .receive
            .lend(async |receiving| {
                receiving
                    .stream
                    .read_chunk(limit)
                    .run_within(deadline, Type::Closed)
                    .await
            })
            .await?;
        Ok(chunk.map(|bytes| bytes.to_vec()))
    }
}
