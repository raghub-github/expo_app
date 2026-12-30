package com.gatimitra.partner.gmprinter;

/**
 * One open link to one printer (Bluetooth Classic, BLE, USB or TCP). Every method is blocking and
 * is called from the connection's own single-thread executor, never from the UI thread.
 *
 * Truthfulness: {@link #write} returns only when the transport accepted EVERY byte (that is
 * delivery to the socket / Bluetooth stack / USB endpoint, not proof that paper came out). On
 * failure it throws with the number of bytes accepted (0 none, n some, -1 unknown).
 */
interface PrinterTransport {
  void open(int timeoutMs) throws TransportException;

  int write(byte[] data, int timeoutMs) throws TransportException;

  /**
   * Reads up to {@code max} bytes, waiting at most {@code timeoutMs}; an empty array when nothing
   * arrived. Throws UNSUPPORTED on a one-way link.
   */
  byte[] read(int max, int timeoutMs) throws TransportException;

  /** Discards bytes already received (a stale status reply must not answer a new query). */
  void drainInput();

  /** True when the printer can answer (status queries are possible). */
  boolean twoWay();

  /** Largest single write the transport makes (bytes). */
  int maxChunk();

  boolean isOpen();

  void close();

  /** Diagnostics without addresses, e.g. "BLE mtu 185, write without response". */
  String describe();
}
