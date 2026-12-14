package com.gatimitra.customer.gmnative;

import android.app.Activity;
import android.content.Intent;
import android.util.Log;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.BaseActivityEventListener;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableArray;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.bridge.ReadableMapKeySetIterator;
import com.facebook.react.bridge.ReadableType;
import com.facebook.react.bridge.WritableMap;
import com.razorpay.Checkout;
import com.razorpay.CheckoutActivity;
import com.razorpay.ExternalWalletListener;
import com.razorpay.PaymentData;
import com.razorpay.PaymentResultWithDataListener;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.concurrent.atomic.AtomicReference;

/**
 * Crash-safe bridge to Razorpay Standard Checkout (native Android sheet).
 *
 * Replaces react-native-razorpay 2.3.1's RazorpayModule on the JS side because
 * that module can kill the app and can hang checkout forever:
 *
 *  1. It hands the SDK {@code getCurrentActivity()} instead of the activity that
 *     received the result. When MainActivity was recreated while the sheet / UPI
 *     app was in front, that is null and the SDK's createPaymentData() NPEs on
 *     SharedPreferences outside any try/catch -> process dies on payment return.
 *  2. If its JS emit throws, the SDK reports it with Toast.makeText(activity)
 *     on that same (possibly null) activity -> second crash path.
 *  3. open() swallows every exception and does nothing when the activity is
 *     null, so JS waits for an event that never comes (stuck "Opening payment").
 *
 * This module:
 *  - launches CheckoutActivity with its OWN request code, so the still
 *    autolinked RazorpayModule (instantiated eagerly by React Native) never
 *    processes our results;
 *  - passes the result-carrying activity (never null) to the SDK;
 *  - resolves exactly one JS promise per open() with a plain status object and
 *    never rejects / never throws out of a callback;
 *  - reports "activity_unavailable" / "open_failed" instead of hanging.
 */
public class GmRazorpayModule extends ReactContextBaseJavaModule {
  public static final String NAME = "GmRazorpayCheckout";
  private static final String TAG = "GmRazorpay";

  /** Ours; deliberately != Checkout.RZP_REQUEST_CODE (62442). Lower 16 bits only. */
  static final int GM_RZP_REQUEST_CODE = 19794;

  private final AtomicReference<Promise> pending = new AtomicReference<>(null);

  private final BaseActivityEventListener activityListener =
      new BaseActivityEventListener() {
        @Override
        public void onActivityResult(
            Activity activity, int requestCode, int resultCode, Intent data) {
          if (requestCode != GM_RZP_REQUEST_CODE) return;
          handleCheckoutResult(activity, resultCode, data);
        }
      };

  public GmRazorpayModule(ReactApplicationContext reactContext) {
    super(reactContext);
    reactContext.addActivityEventListener(activityListener);
  }

  @Override
  public String getName() {
    return NAME;
  }

  /** Lets JS confirm this binary ships the hardened bridge. */
  @ReactMethod
  public void isAvailable(Promise promise) {
    promise.resolve(true);
  }

  @ReactMethod
  public void open(final ReadableMap options, final Promise promise) {
    final Activity activity = getReactApplicationContext().getCurrentActivity();
    if (activity == null || activity.isFinishing()) {
      safeResolve(
          promise,
          errorMap(-1, "activity_unavailable", "Payment screen is not ready. Please try again."));
      return;
    }

    final String optionsJson;
    try {
      optionsJson = readableMapToJson(options).toString();
    } catch (Throwable t) {
      safeResolve(promise, errorMap(-1, "invalid_options", String.valueOf(t.getMessage())));
      return;
    }

    Promise previous = pending.getAndSet(promise);
    if (previous != null) {
      safeResolve(previous, errorMap(-3, "superseded", "A newer payment attempt replaced this one."));
    }

    activity.runOnUiThread(
        new Runnable() {
          @Override
          public void run() {
            try {
              if (activity.isFinishing()) {
                throw new IllegalStateException("activity finishing");
              }
              Intent intent = new Intent(activity, CheckoutActivity.class);
              intent.putExtra("OPTIONS", optionsJson);
              intent.putExtra("FRAMEWORK", "react_native");
              activity.startActivityForResult(intent, GM_RZP_REQUEST_CODE);
            } catch (Throwable t) {
              Log.w(TAG, "open failed", t);
              if (pending.compareAndSet(promise, null)) {
                safeResolve(promise, errorMap(-1, "open_failed", String.valueOf(t.getMessage())));
              }
            }
          }
        });
  }

  private void handleCheckoutResult(Activity activity, int resultCode, Intent data) {
    final Promise promise = pending.getAndSet(null);
    if (promise == null) {
      // JS context that asked for this payment is gone (reload). The backend
      // webhook / reconciler still settles the order; nothing to resolve here.
      Log.w(TAG, "checkout result without a pending JS promise, resultCode=" + resultCode);
      return;
    }
    final ResultListener listener = new ResultListener(promise);
    try {
      Checkout.handleActivityResult(
          activity, Checkout.RZP_REQUEST_CODE, resultCode, data, listener, listener);
    } catch (Throwable t) {
      Log.w(TAG, "handleActivityResult threw", t);
      listener.fail(-2, "result_handling_failed", String.valueOf(t.getMessage()));
    }
    // The SDK always calls back synchronously; never leave JS waiting if it did not.
    listener.settleIfUnresolved(resultCode);
  }

  private static final class ResultListener
      implements PaymentResultWithDataListener, ExternalWalletListener {
    private final Promise promise;
    private boolean settled = false;

    ResultListener(Promise promise) {
      this.promise = promise;
    }

    @Override
    public void onPaymentSuccess(String razorpayPaymentId, PaymentData paymentData) {
      try {
        JSONObject json = paymentData != null ? paymentData.getData() : null;
        WritableMap map = Arguments.createMap();
        map.putString("status", "success");
        map.putString(
            "razorpay_payment_id",
            firstNonEmpty(
                optString(json, "razorpay_payment_id"),
                paymentData != null ? paymentData.getPaymentId() : null,
                razorpayPaymentId));
        map.putString(
            "razorpay_order_id",
            firstNonEmpty(
                optString(json, "razorpay_order_id"),
                paymentData != null ? paymentData.getOrderId() : null));
        map.putString(
            "razorpay_signature",
            firstNonEmpty(
                optString(json, "razorpay_signature"),
                paymentData != null ? paymentData.getSignature() : null));
        settle(map);
      } catch (Throwable t) {
        fail(-2, "result_handling_failed", String.valueOf(t.getMessage()));
      }
    }

    @Override
    public void onPaymentError(int code, String response, PaymentData paymentData) {
      try {
        WritableMap map = Arguments.createMap();
        map.putString("status", "error");
        map.putInt("code", code);
        map.putString("description", response != null ? response : "");
        JSONObject err = parseErrorObject(response);
        if (err == null && paymentData != null) {
          JSONObject data = paymentData.getData();
          if (data != null) err = data.optJSONObject("error");
        }
        if (err != null) {
          map.putString("errorCode", err.optString("code", ""));
          map.putString("errorDescription", err.optString("description", ""));
          map.putString("errorReason", err.optString("reason", ""));
          map.putString("errorSource", err.optString("source", ""));
          map.putString("errorStep", err.optString("step", ""));
          JSONObject meta = err.optJSONObject("metadata");
          if (meta != null) {
            map.putString("razorpay_payment_id", meta.optString("payment_id", ""));
            map.putString("razorpay_order_id", meta.optString("order_id", ""));
          }
        }
        settle(map);
      } catch (Throwable t) {
        fail(code, "result_handling_failed", String.valueOf(t.getMessage()));
      }
    }

    @Override
    public void onExternalWalletSelected(String walletName, PaymentData paymentData) {
      try {
        WritableMap map = Arguments.createMap();
        map.putString("status", "external_wallet");
        map.putString("wallet", walletName != null ? walletName : "");
        settle(map);
      } catch (Throwable t) {
        fail(-2, "result_handling_failed", String.valueOf(t.getMessage()));
      }
    }

    void fail(int code, String reason, String description) {
      settle(errorMap(code, reason, description));
    }

    void settleIfUnresolved(int resultCode) {
      if (!settled) {
        fail(resultCode, "no_callback", "Payment result was not delivered.");
      }
    }

    private void settle(WritableMap map) {
      if (settled) return;
      settled = true;
      safeResolve(promise, map);
    }
  }

  private static JSONObject parseErrorObject(String response) {
    if (response == null) return null;
    String trimmed = response.trim();
    if (!trimmed.startsWith("{")) return null;
    try {
      return new JSONObject(trimmed).optJSONObject("error");
    } catch (Throwable ignored) {
      return null;
    }
  }

  private static WritableMap errorMap(int code, String reason, String description) {
    WritableMap map = Arguments.createMap();
    map.putString("status", "error");
    map.putInt("code", code);
    map.putString("reason", reason != null ? reason : "");
    map.putString("description", description != null ? description : "");
    return map;
  }

  private static void safeResolve(Promise promise, Object value) {
    if (promise == null) return;
    try {
      promise.resolve(value);
    } catch (Throwable t) {
      Log.w(TAG, "promise resolve failed", t);
    }
  }

  private static String optString(JSONObject json, String key) {
    if (json == null) return "";
    try {
      return json.optString(key, "");
    } catch (Throwable ignored) {
      return "";
    }
  }

  private static String firstNonEmpty(String... values) {
    for (String v : values) {
      if (v != null && v.length() > 0 && !"null".equals(v)) return v;
    }
    return "";
  }

  static JSONObject readableMapToJson(ReadableMap map) throws JSONException {
    JSONObject out = new JSONObject();
    if (map == null) return out;
    ReadableMapKeySetIterator it = map.keySetIterator();
    while (it.hasNextKey()) {
      String key = it.nextKey();
      ReadableType type = map.getType(key);
      if (type == ReadableType.Null) {
        out.put(key, JSONObject.NULL);
      } else if (type == ReadableType.Boolean) {
        out.put(key, map.getBoolean(key));
      } else if (type == ReadableType.Number) {
        putNumber(out, key, map.getDouble(key));
      } else if (type == ReadableType.String) {
        String s = map.getString(key);
        out.put(key, s != null ? s : JSONObject.NULL);
      } else if (type == ReadableType.Map) {
        out.put(key, readableMapToJson(map.getMap(key)));
      } else if (type == ReadableType.Array) {
        out.put(key, readableArrayToJson(map.getArray(key)));
      }
    }
    return out;
  }

  static JSONArray readableArrayToJson(ReadableArray array) throws JSONException {
    JSONArray out = new JSONArray();
    if (array == null) return out;
    for (int i = 0; i < array.size(); i++) {
      ReadableType type = array.getType(i);
      if (type == ReadableType.Null) {
        out.put(JSONObject.NULL);
      } else if (type == ReadableType.Boolean) {
        out.put(array.getBoolean(i));
      } else if (type == ReadableType.Number) {
        double d = array.getDouble(i);
        if (isIntegral(d)) out.put((long) d);
        else out.put(d);
      } else if (type == ReadableType.String) {
        String s = array.getString(i);
        out.put(s != null ? s : JSONObject.NULL);
      } else if (type == ReadableType.Map) {
        out.put(readableMapToJson(array.getMap(i)));
      } else if (type == ReadableType.Array) {
        out.put(readableArrayToJson(array.getArray(i)));
      }
    }
    return out;
  }

  /** Amounts are paise integers; never send 11800.0 to Checkout. */
  private static void putNumber(JSONObject out, String key, double d) throws JSONException {
    if (isIntegral(d)) out.put(key, (long) d);
    else out.put(key, d);
  }

  private static boolean isIntegral(double d) {
    return !Double.isNaN(d)
        && !Double.isInfinite(d)
        && d == Math.rint(d)
        && Math.abs(d) < 9.0e15;
  }
}
