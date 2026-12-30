package com.gatimitra.partner.gmprinter;

/**
 * A printer transport failure. {@code code} is one of the codes the JS adapter maps to the KOT
 * engine's PrinterErrorCode (PERMISSION_DENIED, BLUETOOTH_OFF, NOT_FOUND, NOT_PAIRED,
 * CONNECT_FAILED, CONNECT_TIMEOUT, DISCONNECTED, WRITE_FAILED, WRITE_TIMEOUT, UNSUPPORTED,
 * INVALID_TARGET, BUSY, UNKNOWN).
 */
public final class TransportException extends Exception {
  public final String code;
  /** 0 = provably nothing sent; n = n bytes accepted by the transport; -1 = unknown. */
  public final int bytesWritten;

  public TransportException(String code, String message) {
    this(code, message, 0, null);
  }

  public TransportException(String code, String message, int bytesWritten) {
    this(code, message, bytesWritten, null);
  }

  public TransportException(String code, String message, int bytesWritten, Throwable cause) {
    super(message, cause);
    this.code = code;
    this.bytesWritten = bytesWritten;
  }
}
