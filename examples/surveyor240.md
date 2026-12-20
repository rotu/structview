# Surveyor 240-16 packets

## AtofPointData

ID 3012, from Surveyor. Detected points, as angle and time of flight.

Size: variable.

| Offset | Field           | Type                                                  | Remarks                                                                  |
| -----: | --------------- | ----------------------------------------------------- | ------------------------------------------------------------------------ |
|      0 | `pwr_up_msec`   | `u32`                                                 | Time at start of ping, milliseconds since power on                       |
|      4 | `utc_msec`      | `u64`                                                 | Time at start of ping, UTC milliseconds (1970 epoch); 0 if not available |
|     12 | `listening_sec` | `f32`                                                 | Time from start of ping to last range bin                                |
|     16 | `sos_mps`       | `f32`                                                 | Speed of sound (meters per second) used in angle calculations            |
|     20 | `ping_number`   | `u32`                                                 | Assigned sequentially from power on                                      |
|     24 | `ping_hz`       | `u32`                                                 | Frequency of the ping signal (hertz)                                     |
|     28 | `pulse_sec`     | `f32`                                                 | Pulse length in seconds                                                  |
|     36 | `num_points`    | `u16`                                                 | Number of points in `points`                                             |
|     40 | `points`        | `num_points` × [AtofPoint](#atofpoint), 16 bytes each |                                                                          |

## AttitudeReport

ID 504, from Surveyor. The attitude (pitch and roll) of the device, from its internal sensors.

Size: 36 bytes.

| Offset | Field         | Type                    | Remarks                                                                                                                                                               |
| -----: | ------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|      0 | `up_vec`      | [Vec3](#vec3), 12 bytes | World up vector, in device coordinates: x forward, y port, z up. Pitch (bow up) = asin(up_vec.x); roll (port up) = atan2(up_vec.y, up_vec.z), with the cable end aft. |
|     24 | `utc_msec`    | `u64`                   | UTC milliseconds (1970 epoch); 0 if not available                                                                                                                     |
|     32 | `pwr_up_msec` | `u32`                   | Milliseconds since power up                                                                                                                                           |

## Packet

Every Cerulean Ping Protocol packet: an 8-byte header, the payload, and a checksum. In payloads, 16-bit fields are aligned on 2-byte boundaries, and larger fields (`u64` too) on 4-byte boundaries. Parsers should skip packets they do not know, and allow payloads longer than they expect: later versions may add fields.

Size: variable.

| Offset | Field            | Type                    | Remarks                                                                                                      |
| -----: | ---------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------ |
|      0 | `start`          | UTF-8 string            | Always `BR` (0x42 0x52)                                                                                      |
|      2 | `payload_length` | `u16`                   | N: number of bytes in the payload                                                                            |
|      4 | `packet_id`      | `u16`                   | Which payload follows; see each payload's ID                                                                 |
|      6 | `src_device_id`  | `u8`                    | Which device the packet is coming from; usually 0                                                            |
|      7 | `dst_device_id`  | `u8`                    | Which device the packet is going to; usually 0, 255 for all                                                  |
|      8 | `payload`        | `payload_length` × `u8` | Specific to each `packet_id`                                                                                 |
|        | `checksum`       | computed                | u16 right after the payload: the sum of every byte before it, truncated to 16 bits. Not necessarily aligned. |

## SetNetInfo

ID 17, to Surveyor. Network settings, for synchronizing to UTC from a time server.

Size: 12 bytes.

| Offset | Field            | Type  | Remarks                                                                                                                      |
| -----: | ---------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------- |
|      0 | `ntp_ip_address` | `u32` | IP address of device. The first octet is the least significant byte: 192.168.2.2 is `192 \| 168 << 8 \| 2 << 16 \| 2 << 24`. |
|      4 | `subnet_mask`    | `u32` | Subnet mask of device IP, for routing to server                                                                              |
|      8 | `gateway_ip`     | `u32` | Gateway for routing to the NTP server, if it is on another subnet; else 0                                                    |

## SetPingParameters

ID 3023, to Surveyor. Controls how Surveyor pings.

Size: 36 bytes.

| Offset | Field                        | Type   | Remarks                                                                                                                                                                       |
| -----: | ---------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|      0 | `start_mm`                   | `i32`  | Start range in mm at which echo data is recorded. Ignored in auto range mode. Will be forced to 5% of end range as a minimum.                                                 |
|      4 | `end_mm`                     | `i32`  | Slant range in mm over which echo data is recorded. Negative enables auto bottom tracking, with abs(end_mm) as the maximum slant range; 0 enables it with a maximum of 100 m. |
|      8 | `sos_mps`                    | `f32`  | Speed of sound, meters per second                                                                                                                                             |
|     12 | `gain_index`                 | `i16`  | -1 for auto gain (recommended); manual gain from 0 to 10                                                                                                                      |
|     14 | `msec_per_ping`              | `i16`  | Pings per second = 1000 / msec_per_ping, an upper limit: range and speed of sound may lower it                                                                                |
|     16 | `pulse_width_usec`           | `u16`  | Deprecated: use `pulse_len_steps`. Earlier code still works, with a pulse of 1.5 range bins.                                                                                  |
|     18 | `diagnostic_injected_signal` | `u8`   | Must be 0                                                                                                                                                                     |
|     19 | `ping_enable`                | `bool` | True to start or continue pinging, false to stop                                                                                                                              |
|     20 | `enable_channel_data`        | `bool` | Used by SonarView, but not necessary. Log files are much larger with it.                                                                                                      |
|     22 | `enable_yz_point_data`       | `bool` | Prefer `enable_atof_data`                                                                                                                                                     |
|     23 | `enable_atof_data`           | `bool` | Enable angle and time of flight for each detected point                                                                                                                       |
|     24 | `target_ping_hz`             | `i32`  | Set to 240000. Used internally for production testing only.                                                                                                                   |
|     28 | `n_range_steps`              | `u16`  | Range resolution in range steps, from 200 to 800                                                                                                                              |
|     32 | `pulse_len_steps`            | `f32`  | Pulse length in range steps. Recommended value is 1.5.                                                                                                                        |

## WaterStats

ID 118, from Surveyor. The temperature and pressure of the water.

Size: 8 bytes.

| Offset | Field         | Type  | Remarks |
| -----: | ------------- | ----- | ------- |
|      0 | `temperature` | `f32` | °C      |
|      4 | `pressure`    | `f32` | bar     |

## YzPointData

ID 3011, from Surveyor. Not recommended: prefer `AtofPointData`. Detected points, in meters across and down.

Size: variable.

| Offset | Field            | Type                                             | Remarks                                                         |
| -----: | ---------------- | ------------------------------------------------ | --------------------------------------------------------------- |
|      0 | `timestamp_msec` | `u32`                                            | Milliseconds since power on                                     |
|      4 | `ping_number`    | `u32`                                            | Assigned sequentially from power on                             |
|      8 | `sos_mps`        | `f32`                                            | Speed of sound, meters per second, used for these computations  |
|     12 | `up_vec`         | [Vec3](#vec3), 12 bytes                          | World up vector, in device coordinates: x forward, y port, z up |
|     76 | `water_degC`     | `f32`                                            | -1000 if sensor not installed                                   |
|     80 | `water_bar`      | `f32`                                            | Water pressure in bar; -1000 if sensor not installed            |
|     88 | `start_m`        | `f32`                                            | Range at the beginning of the analyzed signals for this ping    |
|     92 | `end_m`          | `f32`                                            | Range at the end of the analyzed signals for this ping          |
|     98 | `num_points`     | `u16`                                            | Number of points in `points`                                    |
|    100 | `points`         | `num_points` × [YzPoint](#yzpoint), 8 bytes each |                                                                 |

## AtofPoint

A detected point. y = distance × sin(angle), z = −distance × cos(angle).

Size: 16 bytes.

| Offset | Field   | Type  | Remarks                                                         |
| -----: | ------- | ----- | --------------------------------------------------------------- |
|      0 | `angle` | `f32` | Radians, positive to port                                       |
|      4 | `tof`   | `f32` | Time of flight, seconds. Distance = 0.5 × speed of sound × tof. |

## Vec3

A vector in the device coordinate system: x forward, y port, z up

Size: 12 bytes.

| Offset | Field | Type  | Remarks |
| -----: | ----- | ----- | ------- |
|      0 | `x`   | `f32` |         |
|      4 | `y`   | `f32` |         |
|      8 | `z`   | `f32` |         |

## YzPoint

Size: 8 bytes.

| Offset | Field | Type  | Remarks                                          |
| -----: | ----- | ----- | ------------------------------------------------ |
|      0 | `y`   | `f32` | Athwartships offset in meters, positive to port  |
|      4 | `z`   | `f32` | Depth in meters, positive up, so always negative |
