//! API keys live in Windows Credential Manager, never in SQLite or plain files.
use anyhow::{anyhow, Result};
use windows::core::{HSTRING, PWSTR};
use windows::Win32::Security::Credentials::{
    CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_FLAGS, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
};

/// Keys saved before the app was renamed live under "Lumi/…"; they are still read.
const PREFIXES: [&str; 2] = ["Yuki", "Lumi"];

fn target(prefix: &str, name: &str) -> HSTRING {
    HSTRING::from(format!("{prefix}/{name}"))
}

pub fn set(name: &str, secret: &str) -> Result<()> {
    if secret.is_empty() {
        return delete(name);
    }
    let mut tw: Vec<u16> = format!("Yuki/{name}").encode_utf16().chain(std::iter::once(0)).collect();
    let mut user: Vec<u16> = "yuki".encode_utf16().chain(std::iter::once(0)).collect();
    let mut blob = secret.as_bytes().to_vec();
    let cred = CREDENTIALW {
        Flags: CRED_FLAGS(0),
        Type: CRED_TYPE_GENERIC,
        TargetName: PWSTR(tw.as_mut_ptr()),
        CredentialBlobSize: blob.len() as u32,
        CredentialBlob: blob.as_mut_ptr(),
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        UserName: PWSTR(user.as_mut_ptr()),
        ..Default::default()
    };
    unsafe { CredWriteW(&cred, 0) }.map_err(|e| anyhow!("CredWrite failed: {e}"))
}

pub fn get(name: &str) -> Option<String> {
    PREFIXES.iter().find_map(|p| read(&target(p, name)))
}

fn read(t: &HSTRING) -> Option<String> {
    let mut p: *mut CREDENTIALW = std::ptr::null_mut();
    unsafe {
        if CredReadW(t, CRED_TYPE_GENERIC, None, &mut p).is_err() || p.is_null() {
            return None;
        }
        let c = &*p;
        let bytes = std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize).to_vec();
        CredFree(p as *const _);
        String::from_utf8(bytes).ok()
    }
}

pub fn delete(name: &str) -> Result<()> {
    for p in PREFIXES {
        let _ = unsafe { CredDeleteW(&target(p, name), CRED_TYPE_GENERIC, None) };
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn roundtrip() {
        super::set("unit-test", "abc123").unwrap();
        assert_eq!(super::get("unit-test").as_deref(), Some("abc123"));
        super::delete("unit-test").unwrap();
        assert!(super::get("unit-test").is_none());
    }
}
