//! A P-256 public key, as the record keeps it.

use super::Unreadable;

/// The tag SEC 1 puts before an uncompressed point's x and y.
const UNCOMPRESSED: u8 = 0x04;

/// An uncompressed P-256 point, as SEC 1 and X9.62 write it: `0x04`, then x and y. Only made with
/// that tag; whether it's on the curve is the provider's to check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Point([u8; 65]);

/// The point from its 65 bytes: the length is the caller's to check, and the type's to prove.
impl TryFrom<[u8; 65]> for Point {
    type Error = Unreadable;

    fn try_from(point: [u8; 65]) -> Result<Self, Unreadable> {
        if point[0] != UNCOMPRESSED {
            return Err(Unreadable::Compressed);
        }

        Ok(Self(point))
    }
}

impl Point {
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
        assert_eq!(Point::try_from([4; 65]), Ok(Point([4; 65])));
    }

    #[test]
    fn refuses_a_point_without_its_tag() {
        let mut compressed = [4; 65];
        compressed[0] = 2;
        assert_eq!(Point::try_from(compressed), Err(Unreadable::Compressed));
    }
}
