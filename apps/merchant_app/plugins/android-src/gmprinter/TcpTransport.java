package com.gatimitra.partner.gmprinter;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.util.Arrays;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.atomic.AtomicBoolean;

/** Wi-Fi / LAN printer: raw TCP (usually port 9100). Two-way: most printers answer DLE EOT. */
final class TcpTransport implements PrinterTransport {
  private static final int DEFAULT_CHUNK = 4096;

  private final String host;
  private final int port;
  private final int chunk;
  private final int chunkDelayMs;
  private volatile Socket socket;
  private OutputStream out;
  private InputStream in;

  TcpTransport(String host, int port, int chunk, int chunkDelayMs) throws TransportException {
    if (!TransportUtil.isAllowedPrinterHost(host)) {
      throw new TransportException("INVALID_TARGET", "Use the printer's local network address (for example 192.168.1.50)");
    }
    if (!TransportUtil.isAllowedPrinterPort(port)) {
      throw new TransportException("INVALID_TARGET", "This port cannot be used for a printer (use 9100 or 1024-65535)");
    }
    this.host = host.trim();
    this.port = port;
    this.chunk = chunk > 0 ? Math.min(chunk, 65536) : DEFAULT_CHUNK;
    this.chunkDelayMs = Math.max(0, Math.min(chunkDelayMs, 500));
  }

  @Override
  public void open(int timeoutMs) throws TransportException {
    close();
    Socket s = new Socket();
    try {
      s.setTcpNoDelay(true);
      s.setKeepAlive(true);
      s.connect(new InetSocketAddress(host, port), Math.max(1000, timeoutMs));
      s.setSoTimeout(1000);
      out = s.getOutputStream();
      in = s.getInputStream();
      socket = s;
    } catch (SocketTimeoutException e) {
      TransportUtil.closeQuietly(s);
      throw new TransportException("CONNECT_TIMEOUT", "The printer did not answer on the network", 0, e);
    } catch (IOException e) {
      TransportUtil.closeQuietly(s);
      throw new TransportException("CONNECT_FAILED", "Could not connect to the network printer", 0, e);
    }
  }

  @Override
  public int write(byte[] data, int timeoutMs) throws TransportException {
    final Socket s = socket;
    if (s == null || s.isClosed()) throw new TransportException("DISCONNECTED", "Printer not connected", 0);
    final AtomicBoolean timedOut = new AtomicBoolean(false);
    ScheduledFuture<?> watchdog = TransportUtil.arm(timeoutMs, () -> {
      timedOut.set(true);
      TransportUtil.closeQuietly(s);
    });
    int accepted = 0;
    try {
      while (accepted < data.length) {
        int n = Math.min(chunk, data.length - accepted);
        out.write(data, accepted, n);
        out.flush();
        accepted += n;
        if (chunkDelayMs > 0 && accepted < data.length) TransportUtil.sleepQuietly(chunkDelayMs);
      }
      return accepted;
    } catch (IOException e) {
      socket = null;
      TransportUtil.closeQuietly(s);
      // A chunk was in flight: how much of it left is unknown unless nothing was accepted before.
      int known = accepted > 0 ? accepted : -1;
      if (timedOut.get()) throw new TransportException("WRITE_TIMEOUT", "The printer stopped taking data", known, e);
      throw new TransportException("WRITE_FAILED", "The network connection to the printer broke", known, e);
    } finally {
      watchdog.cancel(false);
    }
  }

  @Override
  public byte[] read(int max, int timeoutMs) throws TransportException {
    Socket s = socket;
    if (s == null || s.isClosed()) throw new TransportException("DISCONNECTED", "Printer not connected", 0);
    byte[] buf = new byte[Math.max(1, max)];
    try {
      s.setSoTimeout(Math.max(1, timeoutMs));
      int n = in.read(buf);
      if (n < 0) {
        close();
        throw new TransportException("DISCONNECTED", "The printer closed the connection", 0);
      }
      return Arrays.copyOf(buf, n);
    } catch (SocketTimeoutException e) {
      return new byte[0];
    } catch (IOException e) {
      close();
      throw new TransportException("DISCONNECTED", "The network connection to the printer broke", 0, e);
    }
  }

  @Override
  public void drainInput() {
    try {
      InputStream i = in;
      if (i == null) return;
      int avail = i.available();
      while (avail > 0) {
        long skipped = i.skip(avail);
        if (skipped <= 0) break;
        avail = i.available();
      }
    } catch (IOException ignored) {
      // nothing to drain
    }
  }

  @Override
  public boolean twoWay() {
    return true;
  }

  @Override
  public int maxChunk() {
    return chunk;
  }

  @Override
  public boolean isOpen() {
    Socket s = socket;
    return s != null && s.isConnected() && !s.isClosed();
  }

  @Override
  public void close() {
    Socket s = socket;
    socket = null;
    TransportUtil.closeQuietly(s);
  }

  @Override
  public String describe() {
    return "network, port " + port;
  }
}
