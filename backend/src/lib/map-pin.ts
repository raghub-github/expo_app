/**
 * Checks on pins that come from a phone's map.
 *
 * App versions before this check could open the map on the equator (latitude 0, longitude right)
 * and save that as the customer's home, in the Indian Ocean. Those versions stay installed, so
 * the server refuses the pin and the app shows the message.
 */

export const BROKEN_PIN_MESSAGE =
  "The map pin is not on your location. Please go back, open the map again and set your exact location.";

export class BrokenPinError extends Error {
  readonly code = "invalid_map_pin";
  constructor() {
    super(BROKEN_PIN_MESSAGE);
    this.name = "BrokenPinError";
  }
}

const COLLAPSED_AXIS_DEG = 0.01;

/** One axis is zero: the map lost its position. Nowhere we serve is within 1 km of either line. */
export function isCollapsedPin(latitude: number, longitude: number): boolean {
  return Math.abs(latitude) < COLLAPSED_AXIS_DEG || Math.abs(longitude) < COLLAPSED_AXIS_DEG;
}

/** A saved delivery address needs a 6-digit Indian PIN code, so its pin has to be in India as well. */
export function isDeliverablePin(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= 6 &&
    latitude <= 38 &&
    longitude >= 68 &&
    longitude <= 98
  );
}
