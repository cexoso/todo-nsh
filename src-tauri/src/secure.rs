use std::fs;
use std::path::Path;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;

const PASSPHRASE: &str =
    "T0d0-L1st@G1tee#Sync-2026!x7K9qM4vZ2pR8nW6yB3cF5jH1dL0sA$9eU4iO2uP6yT8rE1wQ5mN3bV7cX0zL";
const SALT: &str = "t0d0-l1st:g1tee:secure-config:v1:8f3a9c2e7b1d4f60";

fn derive_key() -> [u8; 32] {
    use std::sync::OnceLock;
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    *KEY.get_or_init(|| {
        let params = scrypt::Params::new(14, 8, 1, 32).expect("scrypt params");
        let mut out = [0u8; 32];
        scrypt::scrypt(PASSPHRASE.as_bytes(), SALT.as_bytes(), &params, &mut out)
            .expect("scrypt derive");
        out
    })
}

pub fn encrypt(text: &str) -> String {
    let key = derive_key();
    let cipher = Aes256Gcm::new_from_slice(&key).expect("key len");
    let mut iv = [0u8; 12];
    getrandom::getrandom(&mut iv).expect("random iv");
    let nonce = Nonce::from_slice(&iv);
    let ciphertext = cipher.encrypt(nonce, text.as_bytes()).expect("encrypt");
    let mut out = Vec::with_capacity(12 + ciphertext.len());
    out.extend_from_slice(&iv);
    out.extend_from_slice(&ciphertext);
    B64.encode(out)
}

pub fn decrypt(payload: &str) -> Result<String, String> {
    let buf = B64
        .decode(payload.trim().as_bytes())
        .map_err(|_| "加密配置内容无效".to_string())?;
    if buf.len() <= 28 {
        return Err("加密配置内容无效".to_string());
    }
    let key = derive_key();
    let cipher = Aes256Gcm::new_from_slice(&key).expect("key len");
    let iv = &buf[..12];
    let data = &buf[12..];
    let nonce = Nonce::from_slice(iv);
    let plain = cipher
        .decrypt(nonce, data)
        .map_err(|_| "加密配置内容无效".to_string())?;
    String::from_utf8(plain).map_err(|_| "加密配置内容无效".to_string())
}

pub fn load_encrypted(path: &Path) -> Option<serde_json::Value> {
    if !path.exists() {
        return None;
    }
    let raw = fs::read_to_string(path).ok()?;
    let plain = decrypt(&raw).ok()?;
    serde_json::from_str(&plain).ok()
}

pub fn save_encrypted(path: &Path, value: &serde_json::Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let plain = serde_json::to_string(value).map_err(|e| e.to_string())?;
    let encrypted = encrypt(&plain);
    fs::write(path, encrypted).map_err(|e| e.to_string())
}
