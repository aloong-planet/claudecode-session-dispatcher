//! What macOS tells of a process.

use std::ffi::OsStr;
use std::mem::MaybeUninit;
use std::os::unix::ffi::OsStrExt;
use std::path::PathBuf;

/// The folder in which the process `pid` itself works, its symbolic links resolved; of one that was taken away since, the
/// path it had. None when the system does not tell, as of a process that has ended.
pub fn working_folder(pid: u32) -> Option<PathBuf> {
    let mut info = MaybeUninit::<libc::proc_vnodepathinfo>::zeroed();
    let size = size_of::<libc::proc_vnodepathinfo>() as libc::c_int;
    // SAFETY: the buffer has the size that is given with it, and the structure is made of numbers alone, so that it is
    // valid as zeros and as whatever the system writes.
    let (written, info) = unsafe {
        let written = libc::proc_pidinfo(
            libc::c_int::try_from(pid).ok()?,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        );
        (written, info.assume_init())
    };
    let path: Vec<u8> = info
        .pvi_cdir
        .vip_path
        .as_flattened()
        .iter()
        .map(|&byte| byte as u8)
        .take_while(|&byte| byte != 0)
        .collect();
    (written == size && !path.is_empty()).then(|| PathBuf::from(OsStr::from_bytes(&path)))
}
