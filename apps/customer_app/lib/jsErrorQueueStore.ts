/** App-wide JS error queue backed by AsyncStorage (see lib/jsErrorQueue.ts). */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { createJsErrorQueue } from "@/lib/jsErrorQueue";

export const jsErrorQueue = createJsErrorQueue({
  getItem: (key) => AsyncStorage.getItem(key),
  setItem: (key, value) => AsyncStorage.setItem(key, value),
});
