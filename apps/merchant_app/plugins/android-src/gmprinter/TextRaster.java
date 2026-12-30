package com.gatimitra.partner.gmprinter;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;

/**
 * Draws one ticket line in any script (Bengali, Hindi, ...) with the phone's own fonts and returns a
 * 1-bit bitmap for ESC/POS raster printing (GS v 0). Thermal printers' built-in fonts are
 * single-byte code pages, so this is how Indian scripts reach paper.
 *
 * The line comes from the ticket layout, which pads with spaces for a fixed number of columns.
 * A monospace face sized so one character cell is {@code cellDots} wide keeps those columns
 * aligned; characters the monospace face lacks fall back to the system's script fonts. A line
 * wider than the paper wraps onto a second row of the same image.
 */
final class TextRaster {
  private TextRaster() {}

  static final class Result {
    final int width;
    final int height;
    final byte[] data;

    Result(int width, int height, byte[] data) {
      this.width = width;
      this.height = height;
      this.data = data;
    }
  }

  /** Bits set = black dots, rows top to bottom, MSB first, ceil(width / 8) bytes per row. */
  static Result render(String text, boolean bold, boolean big, int maxWidth, int cellDots) {
    if (text == null || text.isEmpty() || maxWidth < 8 || maxWidth > 2048) return null;
    int cell = Math.max(6, Math.min(cellDots, 64)) * (big ? 2 : 1);
    TextPaint paint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
    paint.setColor(Color.BLACK);
    paint.setTypeface(Typeface.MONOSPACE);
    paint.setFakeBoldText(bold);
    paint.setTextSize(100f);
    float advance = paint.measureText("M");
    if (advance <= 0f) return null;
    paint.setTextSize(100f * cell / advance);

    StaticLayout layout = StaticLayout.Builder.obtain(text, 0, text.length(), paint, maxWidth)
        .setAlignment(Layout.Alignment.ALIGN_NORMAL)
        .setIncludePad(false)
        .setLineSpacing(0f, 1f)
        .build();
    int height = Math.min(layout.getHeight(), 1024);
    if (height <= 0) return null;

    Bitmap bitmap = Bitmap.createBitmap(maxWidth, height, Bitmap.Config.ARGB_8888);
    try {
      Canvas canvas = new Canvas(bitmap);
      canvas.drawColor(Color.WHITE);
      layout.draw(canvas);
      int[] px = new int[maxWidth * height];
      bitmap.getPixels(px, 0, maxWidth, 0, 0, maxWidth, height);
      int bytesPerRow = (maxWidth + 7) / 8;
      byte[] out = new byte[bytesPerRow * height];
      for (int y = 0; y < height; y++) {
        int row = y * maxWidth;
        for (int x = 0; x < maxWidth; x++) {
          int c = px[row + x];
          int lum = (Color.red(c) * 299 + Color.green(c) * 587 + Color.blue(c) * 114) / 1000;
          if (lum < 128) out[y * bytesPerRow + (x >> 3)] |= (byte) (0x80 >> (x & 7));
        }
      }
      return new Result(maxWidth, height, out);
    } finally {
      bitmap.recycle();
    }
  }
}
