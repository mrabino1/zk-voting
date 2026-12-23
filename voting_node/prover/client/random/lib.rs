//! NOT FOR PROFIT - civic public good, not a commercial product.
//!
//! Stands in for the crate `getrandom`, which every library here draws its randomness with. In
//! the browser build all of it comes through one import, `device.random`, so that the client
//! has no other way out: `WebAssembly.Module.imports` shows that single function and nothing
//! that could reach a network or a disk.

/// The device gave no randomness.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Error;

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("this device gives no randomness")
    }
}
impl std::error::Error for Error {}

#[cfg(target_arch = "wasm32")]
mod device {
    #[link(wasm_import_module = "device")]
    extern "C" {
        /// `crypto.getRandomValues`: fills all `len` bytes at `out`, or throws.
        fn random(out: *mut u8, len: usize);
    }

    pub fn fill(out: &mut [u8]) -> Result<(), super::Error> {
        // SAFETY: `out` is ours, and as long as we say.
        unsafe { random(out.as_mut_ptr(), out.len()) };
        Ok(())
    }
}

/// For what runs while building, on the builder's machine.
#[cfg(not(target_arch = "wasm32"))]
mod device {
    use std::io::Read;

    pub fn fill(out: &mut [u8]) -> Result<(), super::Error> {
        std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(out)).map_err(|_| super::Error)
    }
}

/// Fills `out` with random bytes (the name in `getrandom` 0.4).
pub fn fill(out: &mut [u8]) -> Result<(), Error> {
    device::fill(out)
}

/// Fills `out` with random bytes (the name in `getrandom` 0.2).
pub fn getrandom(out: &mut [u8]) -> Result<(), Error> {
    device::fill(out)
}
