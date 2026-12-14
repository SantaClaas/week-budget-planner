//! A P-256 public key, as the record keeps it.

use super::{Unreadable, take};

/// The tag SEC 1 puts before an uncompressed point's x and y.
const UNCOMPRESSED: u8 = 0x04;

/// An uncompressed P-256 point, as SEC 1 and X9.62 write it: `0x04`, then x and y. Only made with
/// that tag; whether it's on the curve is the provider's to check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Point([u8; 65]);

impl Point {
    /// Reads the point from the `subjectPublicKey` of its `SubjectPublicKeyInfo`.
    pub(super) fn read(bytes: &[u8]) -> Result<Self, Unreadable> {
        let point = take::<65>(bytes)?;
        if point[0] != UNCOMPRESSED {
            return Err(Unreadable::Compressed);
        }

        Ok(Self(point))
    }

    /// The point's 65 bytes.
    #[must_use]
    pub const fn as_bytes(&self) -> &[u8; 65] {
        &self.0
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn reads_an_uncompressed_point() {
        assert_eq!(Point::read(&[4; 65]), Ok(Point([4; 65])));
    }

    #[test]
    fn refuses_a_point_without_its_tag() {
        let compressed = [[2].as_slice(), &[4; 64]].concat();
        assert_eq!(Point::read(&compressed), Err(Unreadable::Compressed));
    }

    #[test]
    fn refuses_another_length() {
        assert_eq!(
            Point::read(&[4; 33]),
            Err(Unreadable::OtherLength {
                found: 33,
                expected: 65
            })
        );
    }
}
