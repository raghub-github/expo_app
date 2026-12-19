import { AppText as Text } from "@/components/AppText";
import { View, StyleSheet, type StyleProp, type TextStyle } from "react-native";

type Props = {
  children: string;
  textStyle?: StyleProp<TextStyle>;
  numberOfLines?: number;
  maxFontSizeMultiplier?: number;
};

/**
 * Item name with a dashed underline that is exactly as wide as the text
 * (shrink-wrapped). Avoids onLayout/onTextLayout width bugs in flex rows.
 */
export function ItemNameDashedLabel({
  children,
  textStyle,
  numberOfLines = 2,
  maxFontSizeMultiplier,
}: Props) {
  return (
    <View style={styles.wrap}>
      <Text
        style={[styles.text, textStyle]}
        numberOfLines={numberOfLines}
        ellipsizeMode="tail"
        maxFontSizeMultiplier={maxFontSizeMultiplier}
      >
        {children}
      </Text>
      {/* Parent shrink-wraps to text; this rule fills that width only. */}
      <View style={styles.dashClip} pointerEvents="none">
        <View style={styles.dashLine} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Shrink-wrap to the Text; default column alignItems:stretch makes the
  // dash the same width as that text — never wider than the name.
  wrap: {
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  text: {
    flexGrow: 0,
    flexShrink: 1,
  },
  dashClip: {
    marginTop: 1,
    height: 2,
    overflow: "hidden",
  },
  dashLine: {
    marginTop: -1,
    borderStyle: "dashed",
    borderWidth: 1,
    borderColor: "#94A3B8",
  },
});
