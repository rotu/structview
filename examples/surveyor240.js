// The packets of Cerulean Sonar's Surveyor 240-16, from
// https://docs.ceruleansonar.com/c/surveyor-240-16/application-programming-interface and
// https://docs.ceruleansonar.com/c/cerulean-ping-protocol/universal-packet-format
//
// examples/surveyor240.md is their documentation, which `structview-doc` writes from this module:
// `npx structview-doc --title "Surveyor 240-16 packets" surveyor240.js`. Reserved and unused
// fields are left out. Offsets follow the documented field order and alignment; numbers are
// little-endian.
import {
  array,
  bool,
  defineStruct,
  f32,
  fromStruct,
  i16,
  i32,
  string,
  structDataView,
  substruct,
  u16,
  u32,
  u64,
  u8,
} from "@rotu/structview"

const payload_length = { ...u16(2), remarks: "N: number of bytes in the payload" }

export class Packet extends defineStruct({
  start: { ...string(0, 2), remarks: "Always `BR` (0x42 0x52)" },
  payload_length,
  packet_id: { ...u16(4), remarks: "Which payload follows; see each payload's ID" },
  src_device_id: { ...u8(6), remarks: "Which device the packet is coming from; usually 0" },
  dst_device_id: {
    ...u8(7),
    remarks: "Which device the packet is going to; usually 0, 255 for all",
  },
  payload: { ...array(u8, 8, { length: payload_length }), remarks: "Specific to each `packet_id`" },
  checksum: {
    ...fromStruct((p) => structDataView(p).getUint16(8 + p.payload_length, true)),
    remarks:
      "u16 right after the payload: the sum of every byte before it, truncated to 16 bits. Not necessarily aligned.",
  },
}) {
  static REMARKS =
    "Every Cerulean Ping Protocol packet: an 8-byte header, the payload, and a checksum. In payloads, 16-bit fields are aligned on 2-byte boundaries, and larger fields (`u64` too) on 4-byte boundaries. Parsers should skip packets they do not know, and allow payloads longer than they expect: later versions may add fields."
}

class Vec3 extends defineStruct({ x: f32(0), y: f32(4), z: f32(8) }) {
  static BYTE_LENGTH = 12
  static REMARKS = "A vector in the device coordinate system: x forward, y port, z up"
}

export class SetPingParameters extends defineStruct({
  start_mm: {
    ...i32(0),
    remarks:
      "Start range in mm at which echo data is recorded. Ignored in auto range mode. Will be forced to 5% of end range as a minimum.",
  },
  end_mm: {
    ...i32(4),
    remarks:
      "Slant range in mm over which echo data is recorded. Negative enables auto bottom tracking, with abs(end_mm) as the maximum slant range; 0 enables it with a maximum of 100 m.",
  },
  sos_mps: { ...f32(8), remarks: "Speed of sound, meters per second" },
  gain_index: { ...i16(12), remarks: "-1 for auto gain (recommended); manual gain from 0 to 10" },
  msec_per_ping: {
    ...i16(14),
    remarks:
      "Pings per second = 1000 / msec_per_ping, an upper limit: range and speed of sound may lower it",
  },
  pulse_width_usec: {
    ...u16(16),
    remarks:
      "Deprecated: use `pulse_len_steps`. Earlier code still works, with a pulse of 1.5 range bins.",
  },
  diagnostic_injected_signal: { ...u8(18), remarks: "Must be 0" },
  ping_enable: { ...bool(19), remarks: "True to start or continue pinging, false to stop" },
  enable_channel_data: {
    ...bool(20),
    remarks: "Used by SonarView, but not necessary. Log files are much larger with it.",
  },
  enable_yz_point_data: { ...bool(22), remarks: "Prefer `enable_atof_data`" },
  enable_atof_data: {
    ...bool(23),
    remarks: "Enable angle and time of flight for each detected point",
  },
  target_ping_hz: {
    ...i32(24),
    remarks: "Set to 240000. Used internally for production testing only.",
  },
  n_range_steps: { ...u16(28), remarks: "Range resolution in range steps, from 200 to 800" },
  pulse_len_steps: {
    ...f32(32),
    remarks: "Pulse length in range steps. Recommended value is 1.5.",
  },
}) {
  static BYTE_LENGTH = 36
  static REMARKS = "ID 3023, to Surveyor. Controls how Surveyor pings."
}

export class AttitudeReport extends defineStruct({
  up_vec: {
    ...substruct(Vec3, 0),
    remarks:
      "World up vector, in device coordinates: x forward, y port, z up. Pitch (bow up) = asin(up_vec.x); roll (port up) = atan2(up_vec.y, up_vec.z), with the cable end aft.",
  },
  utc_msec: { ...u64(24), remarks: "UTC milliseconds (1970 epoch); 0 if not available" },
  pwr_up_msec: { ...u32(32), remarks: "Milliseconds since power up" },
}) {
  static BYTE_LENGTH = 36
  static REMARKS =
    "ID 504, from Surveyor. The attitude (pitch and roll) of the device, from its internal sensors."
}

export class WaterStats extends defineStruct({
  temperature: { ...f32(0), remarks: "°C" },
  pressure: { ...f32(4), remarks: "bar" },
}) {
  static BYTE_LENGTH = 8
  static REMARKS = "ID 118, from Surveyor. The temperature and pressure of the water."
}

class AtofPoint extends defineStruct({
  angle: { ...f32(0), remarks: "Radians, positive to port" },
  tof: { ...f32(4), remarks: "Time of flight, seconds. Distance = 0.5 × speed of sound × tof." },
}) {
  static BYTE_LENGTH = 16
  static REMARKS = "A detected point. y = distance × sin(angle), z = −distance × cos(angle)."
}

const num_points = { ...u16(36), remarks: "Number of points in `points`" }

export class AtofPointData extends defineStruct({
  pwr_up_msec: { ...u32(0), remarks: "Time at start of ping, milliseconds since power on" },
  utc_msec: {
    ...u64(4),
    remarks: "Time at start of ping, UTC milliseconds (1970 epoch); 0 if not available",
  },
  listening_sec: { ...f32(12), remarks: "Time from start of ping to last range bin" },
  sos_mps: { ...f32(16), remarks: "Speed of sound (meters per second) used in angle calculations" },
  ping_number: { ...u32(20), remarks: "Assigned sequentially from power on" },
  ping_hz: { ...u32(24), remarks: "Frequency of the ping signal (hertz)" },
  pulse_sec: { ...f32(28), remarks: "Pulse length in seconds" },
  num_points,
  points: array(AtofPoint, 40, { length: num_points }),
}) {
  static REMARKS = "ID 3012, from Surveyor. Detected points, as angle and time of flight."
}

class YzPoint extends defineStruct({
  y: { ...f32(0), remarks: "Athwartships offset in meters, positive to port" },
  z: { ...f32(4), remarks: "Depth in meters, positive up, so always negative" },
}) {
  static BYTE_LENGTH = 8
}

const yz_num_points = { ...u16(98), remarks: "Number of points in `points`" }

export class YzPointData extends defineStruct({
  timestamp_msec: { ...u32(0), remarks: "Milliseconds since power on" },
  ping_number: { ...u32(4), remarks: "Assigned sequentially from power on" },
  sos_mps: { ...f32(8), remarks: "Speed of sound, meters per second, used for these computations" },
  up_vec: {
    ...substruct(Vec3, 12),
    remarks: "World up vector, in device coordinates: x forward, y port, z up",
  },
  water_degC: { ...f32(76), remarks: "-1000 if sensor not installed" },
  water_bar: { ...f32(80), remarks: "Water pressure in bar; -1000 if sensor not installed" },
  start_m: { ...f32(88), remarks: "Range at the beginning of the analyzed signals for this ping" },
  end_m: { ...f32(92), remarks: "Range at the end of the analyzed signals for this ping" },
  num_points: yz_num_points,
  points: array(YzPoint, 100, { length: yz_num_points }),
}) {
  static REMARKS =
    "ID 3011, from Surveyor. Not recommended: prefer `AtofPointData`. Detected points, in meters across and down."
}

export class SetNetInfo extends defineStruct({
  ntp_ip_address: {
    ...u32(0),
    remarks:
      "IP address of device. The first octet is the least significant byte: 192.168.2.2 is `192 | 168 << 8 | 2 << 16 | 2 << 24`.",
  },
  subnet_mask: { ...u32(4), remarks: "Subnet mask of device IP, for routing to server" },
  gateway_ip: {
    ...u32(8),
    remarks: "Gateway for routing to the NTP server, if it is on another subnet; else 0",
  },
}) {
  static BYTE_LENGTH = 12
  static REMARKS =
    "ID 17, to Surveyor. Network settings, for synchronizing to UTC from a time server."
}
