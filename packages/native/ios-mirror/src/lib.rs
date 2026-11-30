mod codec;
mod control;
mod input;
#[allow(dead_code)]
mod media;
mod platform;
mod queue;
mod tvos;
pub use idevice::{IdeviceError, core_device::CoreDeviceError};
#[cfg(not(test))]
mod addon;
