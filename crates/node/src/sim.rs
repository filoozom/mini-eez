use alloy_primitives::U256;

/// Human-readable revert data: `Error(string)` text, else hex.
pub fn revert_text(data: &[u8]) -> String {
    if data.len() >= 68 && data[..4] == [0x08, 0xc3, 0x79, 0xa0] {
        let len = U256::from_be_slice(&data[36..68]).saturating_to::<usize>();
        if let Some(s) = data[68..].get(..len) {
            return String::from_utf8_lossy(s).into_owned();
        }
    }
    format!("0x{}", alloy_primitives::hex::encode(data))
}
