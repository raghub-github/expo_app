import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Text, TextInput, View } from "react-native";
import { OTP_BOXES, otpCellsFromCode, otpCellsToCode } from "@/lib/otpDigitEdit";
import { StoreFonts } from "@/constants/storeTypography";

const DARK_SURFACE = "#1A1C1E";
const TEXT_ON_TEAL = "#FFFFFF";
const PLACEHOLDER_GRAY = "#9CA3AF";
const CONTROL_RADIUS = 10;

type Props = {
  cells: string[];
  activeIndex: number;
  editable?: boolean;
  onCellsChange: (cells: string[]) => void;
  onActiveIndexChange: (index: number) => void;
};

function digitsOnly(value: string): string {
  return value.replace(/\D/g, "").slice(0, OTP_BOXES);
}

/**
 * One field owns the code. Separate boxes only draw it.
 * Moving focus per digit drops keys when the user types quickly.
 */
export function OtpCodeInputs({
  cells,
  editable = true,
  onCellsChange,
  onActiveIndexChange,
}: Props) {
  const inputRef = useRef<TextInput>(null);
  const codeRef = useRef(digitsOnly(otpCellsToCode(cells)));
  /** Latest code sent to the parent. Stale parent echoes must not rewind the field. */
  const pendingRef = useRef<string | null>(null);
  const [display, setDisplay] = useState(codeRef.current);
  const [inputKey, setInputKey] = useState(0);

  useEffect(() => {
    const incoming = digitsOnly(otpCellsToCode(cells));
    if (pendingRef.current !== null) {
      if (incoming === pendingRef.current) {
        pendingRef.current = null;
        return;
      }
      // A full code from SMS can arrive before the parent echoes the last key.
      if (incoming.length !== OTP_BOXES) return;
    }
    if (incoming === codeRef.current) return;
    pendingRef.current = null;
    codeRef.current = incoming;
    setDisplay(incoming);
    setInputKey((key) => key + 1);
  }, [cells]);

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 40);
    return () => clearTimeout(t);
  }, []);

  const activeIndex = Math.min(display.length, OTP_BOXES - 1);

  return (
    <View style={styles.row} accessibilityLabel="OTP input">
      {Array.from({ length: OTP_BOXES }, (_, i) => {
        const digit = display[i] ?? "";
        const focused = activeIndex === i;
        return (
          <View
            key={`otp-box-${i}`}
            style={[styles.box, focused && styles.boxActive]}
            pointerEvents="none"
            accessibilityLabel={`OTP digit ${i + 1} of ${OTP_BOXES}`}
          >
            <Text style={[styles.digit, !digit && styles.digitPlaceholder]}>
              {digit || "0"}
            </Text>
          </View>
        );
      })}
      <TextInput
        key={`otp-field-${inputKey}`}
        ref={inputRef}
        style={styles.hiddenInput}
        defaultValue={codeRef.current}
        keyboardType="number-pad"
        inputMode="numeric"
        maxLength={OTP_BOXES}
        caretHidden
        editable={editable}
        autoFocus
        autoCorrect={false}
        autoCapitalize="none"
        autoComplete="sms-otp"
        textContentType="oneTimeCode"
        importantForAutofill="yes"
        showSoftInputOnFocus
        blurOnSubmit={false}
        contextMenuHidden={false}
        selectTextOnFocus={false}
        underlineColorAndroid="transparent"
        selectionColor="transparent"
        allowFontScaling={false}
        onPressIn={() => {
          if (editable) inputRef.current?.focus();
        }}
        onChangeText={(text) => {
          const cleaned = digitsOnly(text);
          if (cleaned !== text) {
            inputRef.current?.setNativeProps({ text: cleaned });
          }
          if (cleaned === codeRef.current) return;
          codeRef.current = cleaned;
          pendingRef.current = cleaned;
          setDisplay(cleaned);
          onCellsChange(otpCellsFromCode(cleaned));
          onActiveIndexChange(cleaned.length === 0 ? 0 : Math.min(cleaned.length, OTP_BOXES - 1));
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    position: "relative",
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 6,
    width: "100%",
  },
  box: {
    flex: 1,
    aspectRatio: 1,
    maxWidth: 56,
    minWidth: 36,
    minHeight: 52,
    backgroundColor: DARK_SURFACE,
    borderWidth: 1,
    borderColor: "transparent",
    borderRadius: CONTROL_RADIUS,
    alignItems: "center",
    justifyContent: "center",
  },
  boxActive: {
    borderColor: "#FFFFFF",
  },
  digit: {
    color: TEXT_ON_TEAL,
    fontSize: 22,
    fontFamily: StoreFonts.poppinsBold,
    textAlign: "center",
    ...(Platform.OS === "android" ? { includeFontPadding: false } : null),
  },
  digitPlaceholder: {
    color: PLACEHOLDER_GRAY,
  },
  hiddenInput: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 2,
    opacity: Platform.OS === "android" ? 0.02 : 0.01,
    color: "transparent",
    backgroundColor: "transparent",
    fontSize: 1,
  },
});
