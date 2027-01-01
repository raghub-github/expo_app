# Customer app data use: what was wasted and what changed (2027-01-01)

For engineers working on the customer app, the image proxy or the website.
Code: #417 (app and server), #418 (website), #420 (one broken photo).

## Result

Scrolling the full store list (16 stores) used to download 36.0 MB of photos.

| | Files | Photos downloaded | Change |
|---|---|---|---|
| Before | 77 | 35.98 MB | |
| Installed app, after the server change (live) | 77 | 5.76 MB | 84% less |
| New app build | 32 | 1.09 MB | 97% less |

These are the sizes of the files each version requests, read from the live image server. They were
**not measured on a phone**. Nothing in the new build column reaches customers until a new app
version is released.

| Other measurements | Before | After |
|---|---|---|
| Store page banner, average | 0.73 MB | 0.05 MB (0.11 MB on the installed app) |
| App artwork, all 70 images | 7.8 MB | 3.6 MB |
| Store banner at thumbnail size, average | 693 KB | 4 KB |
| Dish photo at menu size, average of 60 | 1,590 KB | 23 KB |
| Website design images (3 files) | 5.7 MB | 0.44 MB |

Responses from the API itself are small: 1,344 app calls added up to 0.6 MB over 5 hours. Photos
were the problem, not JSON.

## Causes and fixes

| # | Cause | Fix | Test |
|---|---|---|---|
| 1 | Each list card painted a small banner but also downloaded the merchant's original upload. | Cards warm exactly the file they paint. | `lib/imageSizing.test.ts`, list warm-up |
| 2 | Gallery photos were downloaded for every card, although list cards never show them. | Galleries load only where they can be swiped or rotate. | same |
| 3 | About 35 places asked for the original photo for a 28–200 pt slot. | `displayImageUri(url, width)` with shared sizes in `IMAGE_SLOT_PT`, so one photo is one file across screens. | typecheck, URL tests |
| 4 | Photo quality was part of the URL and differed between Wi-Fi and 4G, so leaving Wi-Fi downloaded every photo again. | Same quality on both. A URL already used is kept when the link drops to 3G. | `lib/imageSizing.test.ts` |
| 5 | The server returned the original when no width was given. Installed apps do this often. | Store photos default to 800 px, icons and tiles to 480 px. `original=1` still returns the upload. | `attachment-display-cap.test.ts` |
| 6 | The referral screen polled every 8 and 10 seconds. | 5 minutes and 60 seconds, plus a refresh when the app returns to the front. | typecheck |
| 7 | Ride and parcel search kept polling every 4 seconds in the background. | Paused in the background, checked again on return. Push notifications still arrive. | typecheck |
| 8 | One gallery photo never loaded because its folder name was recorded twice. | The path is corrected before the access check. | `attachment-access-policy.test.ts` |

Causes 1 to 4, 6 and 7 need the new app build. Causes 5 and 8 are on the server.

## Page by page

Every one of the 86 screens was traced through its imports to the photos, timers and polls it can
reach. 33 screens were changed directly or through a shared component; some of those reach the
store list only through navigation code and show no difference themselves.

| Screen | What changed | Cause |
|---|---|---|
| Food, grocery and classic home; category; near me; crazy deals; free packaging | No originals, no hidden galleries | 1, 2, 3 |
| Meals under price | Dish photos at card size. The page banner keeps its server limit of 1080 px. | 3, 5 |
| Store page | Banner at screen width; dishes, pairings, combos and past orders share the menu file | 1, 3 |
| Item options and dish detail | Share the menu photo file | 3 |
| Cart bar, cart sheet, recently removed | Share the menu photo file | 3 |
| Checkout | Add-on photos share the menu file | 3 |
| Orders list and order details | 128 px store thumbnails | 3 |
| Live tracking (food, parcel, ride) | 128 px rider photos. Map, location updates and live connection unchanged. | 3 |
| Order delivered, tip, rating | 128 px photos | 3 |
| Partner chat | 128 px header photo. Attachments still open at full size. | 3 |
| Ride search, parcel search | No polling in the background | 7 |
| Collections (saved dishes and stores) | Photos at card size | 3 |
| Saved addresses | Door photo thumbnail at 128 px; the preview stays full size | 3 |
| Notification details | Photo at screen width | 3 |
| Referrals | Slower polling | 6 |
| Search | Tiles limited to 480 px by the server | 5 |

**Checked, no change needed (53 screens):** splash, login, OTP, consent, permissions, location
entry, offers, profile and its settings pages, legal pages, devices, language, parcel and ride
booking, fare and payment result pages, group order, store "about", shop, support list and new
ticket. Their timers only drive on-screen countdowns, or already slow down and pause in the
background. Of these 53 screens, 18 do show an image:

- 14 show app artwork and the ride home page shows a banner. Their code did not change; the server's
  size limit covers the artwork.
- Onboarding and ride booking use a store card that already asked for a display-sized photo.
- The two profile pages show the customer's own photo. This work did not change how it loads.
- Store "about" shows a preview of a photo the customer has just picked on the phone.

(Some screens appear in more than one line.)

**Kept on purpose:** the payment confirmation check every 2.5 seconds, live order tracking, and the
full-size image viewers.

## Not done or not measured

- **Real data use on a phone**, including map tiles. Map tiles come straight from Mapbox and do not
  pass through our server.
- **Battery, frame rate and memory.** These need a device.
- **Repeated API calls within seconds.** The server log was cleared by a restart before this was
  counted.
- **519 of 730 dishes have no photo.** None has an uploaded photo that is merely unlinked; merchants
  need to add them.
- **First view of a new photo** can still return the original once, while the small copy is made.

## Test results

Customer app 527 of 527, typecheck clean, Android bundle builds. Backend full suite, real
PostgreSQL and Redis suites passed in CI for each pull request.
