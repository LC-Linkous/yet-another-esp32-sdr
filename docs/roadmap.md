# Roadmap

What is agreed, what is only an idea, and what needs planning first. Dated
entries are when the item was agreed, not when it will be done.

## Agreed, in this order (27 December 2026)

1. ~~Tabs that read as tabs, on both pages.~~ Done.
2. ~~Packet filter with expressions, filter-on-cell and saved filters.~~ Done.
3. ~~Follow one device, with a switch for carrying over to a changed address.~~
   Done. The carry-over rule is in `web/js/ui/follow.js` and the guide. Not
   yet seen on a device that really changes its address.
4. ~~Track view: the followed device over time, click or arrow keys to step,
   and a trail on the I/Q scatter.~~ Done, with four lanes to start with
   (level, offset, I/Q error, gap).
5. ~~Smaller main-page changes: minimise, board health in the top bar, a
   status line, jump to band, the label in the header, the folding control
   strip, keys.~~ Done. Left over: the control strip does not fold by itself
   in the Trace workspace (only while following), and band presets do not
   yet use the tuning surveys, because none has been run on a board.

## Waiting on bench results

- Faster sample rates on the C3 and S3 (an experiment).
- Test tone on the C6.
- Gain calibration with the tone and the capture details.
- Board spectrum (`SPEC`) as a fast, low-data mode.

## Needs planning before it is agreed

- **Flags for interest** (the anomaly detector; planned 27 December).
  1. ~~The watcher and its made-up test data.~~ Done.
  2. ~~Marks on the track, a list of flags, sensitivity, frozen baselines
     with export and import.~~ Done.
  3. A log that can be switched on: appended to a file you choose where the
     browser allows it. Addresses are written as stand-ins by default (the
     same one for the same address within a log, meaningless outside it),
     with a tick box for real addresses, for your own devices.
  4. Possible causes: this device only or every device at once, drift with
     warming, a changed interval, a restart, a changed address. Labelled as
     possible, with the evidence.
  5. A census: who is in range, who arrived, who left, as a range ("at least
     N devices, at most M addresses"). Joining changed addresses is a
     switch, off by default as in Follow, and any join can be undone by hand
     for the session when two devices are known not to be the same.
  6. Watching a frequency or band, to narrow where to capture.
- Colouring rules: tint rows by a filter without hiding the others.
- Drag a time span on the waterfall and see only that slice in the other
  views.
- Align several captures of the same packet type to compare them.
- Measurement cursors between two marks on a time axis.
- Continuous narrowband I/Q on the S3 (`IQS`).
- BPSK/QPSK payload decoding.
- Timed start and BLE transmit power for the signal source.
- A browser smoke test in CI.
