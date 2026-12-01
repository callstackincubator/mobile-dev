use crate::media::hevc::{HevcParameterSets, sps_format};

pub struct Configuration {
    pub revision: u64,
    pub width: u32,
    pub height: u32,
    pub codec: String,
    pub description: Vec<u8>,
    /// Luma bit depth: 8 for SDR, 10 for the Main10 stream a 4K HDR Apple TV output produces.
    pub bit_depth: u8,
}

impl Configuration {
    /// A bounded label for telemetry and the panel: resolution tier and sample depth.
    pub fn stream_class(&self) -> &'static str {
        let tier = if self.width >= 3000 || self.height >= 2000 { "uhd" } else if self.width >= 1900 || self.height >= 1000 { "hd" } else { "sd" };
        match (tier, self.bit_depth > 8) {
            ("uhd", true) => "uhd-10bit", ("uhd", false) => "uhd-8bit",
            ("hd", true) => "hd-10bit", ("hd", false) => "hd-8bit",
            (_, true) => "sd-10bit", (_, false) => "sd-8bit",
        }
    }
}

pub fn configuration(parameters: HevcParameterSets) -> Result<Configuration, String> {
    let mut rbsp = Vec::with_capacity(parameters.sequence_parameter_set.len());
    let mut zeroes = 0;
    for byte in parameters.sequence_parameter_set.iter().skip(2).copied() {
        if zeroes >= 2 && byte == 3 { zeroes = 0; continue; }
        rbsp.push(byte);
        zeroes = if byte == 0 { zeroes + 1 } else { 0 };
    }
    if rbsp.len() < 13 { return Err("Invalid HEVC profile.".into()); }
    let profile = rbsp[1];
    let space = ["", "A", "B", "C"][(profile >> 6) as usize];
    let compatibility = u32::from_be_bytes(rbsp[2..6].try_into().unwrap()).reverse_bits();
    let tier = if profile & 32 == 0 { "L" } else { "H" };
    let mut constraints = rbsp[6..12].to_vec();
    while constraints.last() == Some(&0) { constraints.pop(); }
    let constraint_string = constraints.iter().map(|byte| format!(".{byte:X}")).collect::<String>();
    let codec = format!("hvc1.{space}{}.{compatibility:X}.{tier}{}{constraint_string}", profile & 31, rbsp[12]);
    // A truncated SPS reports 8-bit; Main10 and RExt profiles carry their depth in the SPS.
    let format = sps_format(&parameters.sequence_parameter_set).map_err(|_| "Invalid HEVC sample format.".to_string())?;
    let depth = format.bit_depth_luma.max(format.bit_depth_chroma);
    if depth > 10 || format.chroma_format_idc != 1 { return Err(format!("Unsupported HEVC sample format: {depth}-bit, chroma format {}.", format.chroma_format_idc)); }
    let mut description = vec![1];
    description.extend_from_slice(&rbsp[1..13]);
    description.extend_from_slice(&[0xf0, 0, 0xfc, 0xfc | format.chroma_format_idc, 0xf8 | (format.bit_depth_luma - 8), 0xf8 | (format.bit_depth_chroma - 8), 0, 0, 0x0f, 3]);
    for (nal_type, bytes) in [(32, parameters.video_parameter_set), (33, parameters.sequence_parameter_set), (34, parameters.picture_parameter_set)] {
        let length = u16::try_from(bytes.len()).map_err(|_| "HEVC parameter set exceeds the supported size.")?;
        description.push(0x80 | nal_type);
        description.extend_from_slice(&1u16.to_be_bytes());
        description.extend_from_slice(&length.to_be_bytes());
        description.extend_from_slice(&bytes);
    }
    Ok(Configuration { revision: parameters.revision, width: parameters.pixel_width, height: parameters.pixel_height, codec, description, bit_depth: depth })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Bits { bytes: Vec<u8>, used: u8 }
    impl Bits {
        fn new() -> Self { Self { bytes: Vec::new(), used: 8 } }
        fn bit(&mut self, value: bool) {
            if self.used == 8 { self.bytes.push(0); self.used = 0; }
            if value { *self.bytes.last_mut().unwrap() |= 0x80 >> self.used; }
            self.used += 1;
        }
        fn bits(&mut self, value: u64, count: u32) { for shift in (0..count).rev() { self.bit(value >> shift & 1 == 1); } }
        fn ue(&mut self, value: u32) {
            let coded = u64::from(value) + 1;
            let length = 64 - coded.leading_zeros();
            self.bits(0, length - 1);
            self.bits(coded, length);
        }
        fn finish(mut self) -> Vec<u8> { self.bit(true); while self.used != 8 { self.bit(false); } self.bytes }
    }

    // A 4:2:0 SPS of the given size and bit depth, with emulation prevention applied.
    fn sps(profile: u64, width: u32, height: u32, depth_minus8: u32) -> Vec<u8> {
        let mut bits = Bits::new();
        bits.bits(0, 4); bits.bits(0, 3); bits.bit(true);
        bits.bits(0, 2); bits.bit(false); bits.bits(profile, 5);
        bits.bits(1 << (31 - profile), 32);
        bits.bits(0b1001, 4); bits.bits(0, 43); bits.bit(false);
        bits.bits(153, 8);
        bits.ue(0); bits.ue(1); bits.ue(width); bits.ue(height);
        bits.bit(false);
        bits.ue(depth_minus8); bits.ue(depth_minus8);
        let rbsp = bits.finish();
        let mut nal = vec![0x42, 0x01];
        let mut zeroes = 0;
        for byte in rbsp {
            if zeroes >= 2 && byte <= 3 { nal.push(3); zeroes = 0; }
            nal.push(byte);
            zeroes = if byte == 0 { zeroes + 1 } else { 0 };
        }
        nal
    }

    fn parameters(sps: Vec<u8>, width: u32, height: u32) -> HevcParameterSets {
        HevcParameterSets { revision: 1, pixel_width: width, pixel_height: height, video_parameter_set: vec![0x40, 1, 0xaa], sequence_parameter_set: sps, picture_parameter_set: vec![0x44, 1, 0xbb] }
    }

    #[test]
    fn a_4k_main10_stream_declares_its_bit_depth_to_the_decoder() {
        let configuration = configuration(parameters(sps(2, 3840, 2160, 2), 3840, 2160)).unwrap();
        assert_eq!(configuration.bit_depth, 10);
        assert!(configuration.codec.starts_with("hvc1.2.4.L153"), "{}", configuration.codec);
        assert_eq!(&configuration.description[13..19], &[0xf0, 0, 0xfc, 0xfd, 0xfa, 0xfa]);
        assert_eq!(configuration.stream_class(), "uhd-10bit");
    }

    #[test]
    fn an_sdr_stream_keeps_its_eight_bit_description() {
        let configuration = configuration(parameters(sps(1, 1920, 1080, 0), 1920, 1080)).unwrap();
        assert_eq!(configuration.bit_depth, 8);
        assert!(configuration.codec.starts_with("hvc1.1.2.L153"), "{}", configuration.codec);
        assert_eq!(&configuration.description[13..19], &[0xf0, 0, 0xfc, 0xfd, 0xf8, 0xf8]);
        assert_eq!(configuration.stream_class(), "hd-8bit");
    }

    #[test]
    fn unsupported_sample_formats_fail_explicitly() {
        assert!(configuration(parameters(sps(4, 1920, 1080, 4), 1920, 1080)).is_err());
    }

    #[test]
    fn labels_resolution_and_depth_with_a_bounded_set() {
        let make = |width, height, bit_depth| Configuration { revision: 1, width, height, codec: String::new(), description: vec![], bit_depth };
        assert_eq!(make(3840, 2160, 10).stream_class(), "uhd-10bit");
        assert_eq!(make(3840, 2160, 8).stream_class(), "uhd-8bit");
        assert_eq!(make(1920, 1080, 8).stream_class(), "hd-8bit");
        assert_eq!(make(1280, 720, 10).stream_class(), "sd-10bit");
    }
}
