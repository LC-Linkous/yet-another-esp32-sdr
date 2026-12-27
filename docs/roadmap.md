# Roadmap

What is agreed, what is only an idea, and what needs planning first. Dated
entries are when the item was agreed, not when it will be done.

## Agreed, in this order (27 December 2026)

1. ~~Tabs that read as tabs, on both pages.~~ Done.
2. ~~Packet filter with expressions, filter-on-cell and saved filters.~~ Done.
3. **Follow one device.** A bar naming the device being followed; every view
   then shows only its packets until cleared. Can retune to its channel and
   set *Send* to "where a signal starts". The live views of every capture
   stay as they are: Follow adds to them, it does not replace them.
   - A switch for devices whose address changes (BLE privacy addresses):
     *by address only* (default), or *carry over* to a new address when the
     name, the advertising data and the timing all agree. The second can be
     wrong, so it says each time it carries over and why.
4. **Track view.** A new view type: time left to right, one mark per packet
   of the followed device, lanes for level, frequency offset, I/Q error and
   gap since the last packet. Click a mark to see that packet in the other
   views; arrow keys step. The I/Q scatter keeps the last N packets faded
   behind the current one. More lanes can come later.
5. **Smaller main-page changes.**
   - Windows can be minimised when not in use.
   - A health readout in the top strip (the board health monitor), opening
     the detail on click.
   - One status line saying what the page is doing (waiting for a signal,
     calibrating, paused).
   - Band presets beside the frequency box, from the tuning surveys.
   - The board's label in the header.
   - The tune strip collapses to one line in the Trace workspace and while
     following.
   - Keys: space to pause, F to follow, / for the filter box, arrows to step.

## Waiting on bench results

- Faster sample rates on the C3 and S3 (an experiment).
- Test tone on the C6.
- Gain calibration with the tone and the capture details.
- Board spectrum (`SPEC`) as a fast, low-data mode.

## Needs planning before it is agreed

- **Anomaly detector** (asked for 27 December). Flag a followed device, or a
  frequency, when something departs from its own recent behaviour: level,
  timing, frequency offset, I/Q error, a sequence gap. Open questions: what
  counts as normal and over how long, how to keep false alarms down, and
  whether it runs on the page or on the board. Depends on Follow and the
  track view, which produce the numbers it would watch.
- Colouring rules: tint rows by a filter without hiding the others.
- Drag a time span on the waterfall and see only that slice in the other
  views.
- Align several captures of the same packet type to compare them.
- Measurement cursors between two marks on a time axis.
- Continuous narrowband I/Q on the S3 (`IQS`).
- BPSK/QPSK payload decoding.
- Timed start and BLE transmit power for the signal source.
- A browser smoke test in CI.
