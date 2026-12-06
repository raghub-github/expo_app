import { useEffect, useMemo, useRef, useState } from "react";
import { Animated, StyleSheet, View } from "react-native";
import { AppText } from "@/components/AppText";

type Props = {
  itemNames: string[];
  fallback: string;
  color: string;
};

/** Empty search field — Lora line that slides through this store's dish names. */
export function AnimatedStoreSearchHint({ itemNames, fallback, color }: Props) {
  const phrases = useMemo(() => {
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const raw of itemNames) {
      const name = raw.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(name);
      if (unique.length >= 6) break;
    }
    return unique.length > 0 ? unique.map((name) => `Search ${name}`) : [fallback];
  }, [itemNames, fallback]);

  const phraseKey = phrases.join("\n");
  const [index, setIndex] = useState(0);
  const slide = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    setIndex(0);
    slide.setValue(0);
  }, [phraseKey, slide]);

  useEffect(() => {
    if (phrases.length < 2) return;
    let cancelled = false;
    const id = setInterval(() => {
      Animated.timing(slide, {
        toValue: 1,
        duration: 320,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (!finished || cancelled) return;
        setIndex((current) => (current + 1) % phrases.length);
        slide.setValue(-1);
        Animated.timing(slide, {
          toValue: 0,
          duration: 340,
          useNativeDriver: true,
        }).start();
      });
    }, 3200);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [phraseKey, phrases.length, slide]);

  const safeIndex = index % phrases.length;
  const opacity = slide.interpolate({
    inputRange: [-1, 0, 1],
    outputRange: [0, 1, 0],
  });
  const translateY = slide.interpolate({
    inputRange: [-1, 0, 1],
    outputRange: [8, 0, -8],
  });

  return (
    <View pointerEvents="none" style={styles.slot}>
      <Animated.View style={{ opacity, transform: [{ translateY }] }}>
        <AppText numberOfLines={1} style={[styles.text, { color }]}>
          {phrases[safeIndex]}
        </AppText>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  slot: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    overflow: "hidden",
  },
  text: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "500",
  },
});
