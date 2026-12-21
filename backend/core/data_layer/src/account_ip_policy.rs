//! Evaluate address restrictions on an account's effective Directus policies.

use std::net::{IpAddr, Ipv6Addr};

#[derive(Clone, Copy, PartialEq, Eq)]
struct Address {
    bits: u32,
    value: u128,
}

impl From<IpAddr> for Address {
    fn from(ip: IpAddr) -> Self {
        match ip {
            IpAddr::V4(ip) => Self {
                bits: 32,
                value: u32::from(ip).into(),
            },
            IpAddr::V6(ip) => Self {
                bits: 128,
                value: u128::from(ip),
            },
        }
    }
}

impl Address {
    fn parse(value: &str) -> Option<Self> {
        if value.contains(':') {
            return Some(IpAddr::V6(value.parse::<Ipv6Addr>().ok()?).into());
        }
        // Existing IPv4 policies also accept decimal octets with leading zeros.
        let mut octets = value.split('.');
        let mut bytes = [0; 4];
        for byte in &mut bytes {
            let octet = octets.next()?;
            if !(1..=3).contains(&octet.len()) || !octet.bytes().all(|digit| digit.is_ascii_digit())
            {
                return None;
            }
            *byte = octet.parse().ok()?;
        }
        if octets.next().is_some() {
            return None;
        }
        Some(Self {
            bits: 32,
            value: u32::from_be_bytes(bytes).into(),
        })
    }

    fn bit_mask(self) -> u128 {
        u128::MAX >> (128 - self.bits)
    }

    fn same_family(self, other: Self) -> bool {
        self.bits == other.bits
    }
}

/// Return an error for an invalid configured pattern so the caller can fail closed.
pub(crate) fn matches(ip: IpAddr, pattern: &str) -> Result<bool, InvalidPattern> {
    let ip = Address::from(ip);
    if let Some((lower, upper)) = pattern.split_once('-') {
        let lower = Address::parse(lower).ok_or(InvalidPattern)?;
        let upper = Address::parse(upper).ok_or(InvalidPattern)?;
        if !lower.same_family(upper) || lower.value > upper.value {
            return Err(InvalidPattern);
        }
        return Ok(ip.same_family(lower) && (lower.value..=upper.value).contains(&ip.value));
    }
    if let Some((base, mask)) = pattern.split_once('/') {
        let base = Address::parse(base).ok_or(InvalidPattern)?;
        let mask = if let Ok(prefix) = mask.parse::<u32>() {
            if prefix > base.bits {
                return Err(InvalidPattern);
            }
            let omitted = base.bits - prefix;
            base.bit_mask() & u128::MAX.checked_shl(omitted).unwrap_or(0)
        } else {
            let mask = Address::parse(mask)
                .filter(|mask| base.same_family(*mask))
                .ok_or(InvalidPattern)?;
            mask.value
        };
        return Ok(ip.same_family(base) && (ip.value & mask) == (base.value & mask));
    }
    if pattern.contains('*') {
        let ipv6 = pattern.contains(':');
        let separator = if ipv6 { ':' } else { '.' };
        if pattern
            .split(separator)
            .any(|part| part.contains('*') && part != "*")
        {
            return Err(InvalidPattern);
        }
        let low = Address::parse(&pattern.replace('*', "0")).ok_or(InvalidPattern)?;
        let high = Address::parse(&pattern.replace('*', if ipv6 { "ffff" } else { "255" }))
            .ok_or(InvalidPattern)?;
        let mask = (low.value ^ high.value) ^ low.bit_mask();
        return Ok(ip.same_family(low) && (ip.value & mask) == low.value);
    }
    Ok(Address::parse(pattern).ok_or(InvalidPattern)? == ip)
}

/// The stored address restriction cannot be evaluated.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct InvalidPattern;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_directus_address_restrictions() {
        for (ip, pattern, expected) in [
            ("10.0.0.1", "010.000.000.001", true),
            ("10.0.1.1", "10.0.0.0/24", false),
            ("10.1.0.1", "10.0.0.0/255.0.255.0", true),
            ("10.1.0.1", "10.*.0.*", true),
            ("10.1.1.1", "10.*.0.*", false),
            ("10.1.2.3", "10.0.0.0-10.1.2.3", true),
            ("10.1.2.4", "10.0.0.0-10.1.2.3", false),
            ("10.1.2.4", "0.0.0.0/0", true),
            ("abc::def", "abc:*::def", true),
            ("2001:db8::ff", "2001:db8::abcd/120", false),
            ("2001:db8::abff", "2001:db8::abcd/120", true),
            ("2001:db8::2", "2001:db8::1-2001:db8::2", true),
            ("::ffff:10.1.2.3", "10.0.0.0/8", false),
            ("::ffff:10.1.2.3", "::ffff:10.0.0.0/104", true),
            ("::1", "::/0", true),
        ] {
            assert_eq!(
                matches(ip.parse().unwrap(), pattern),
                Ok(expected),
                "{ip} {pattern}"
            );
        }
    }

    #[test]
    fn invalid_patterns_fail_closed() {
        for pattern in [
            "10.0.0.0/33",
            "10.0.0.2-10.0.0.1",
            "10.0.0.1/ffff::",
            "10.0.1*.0",
            "::/129",
        ] {
            assert_eq!(
                matches("10.0.0.1".parse().unwrap(), pattern),
                Err(InvalidPattern)
            );
        }
    }
}
