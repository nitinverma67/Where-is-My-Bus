# Where Is My Bus — Phase 3: Live map and bus synchronization

React + TypeScript + Vite + Google Maps + Firebase Realtime Database.

## What Phase 3 adds

- Driver GPS updates are written to `liveLocations/{BUS-ID}` in Firebase Realtime Database.
- Student portal listens to the selected bus record and updates the map without refreshing.
- Management portal listens to the complete `liveLocations` collection and displays every bus marker and fleet status.
- The map follows the selected bus in student/driver views and fits the visible fleet when management opens the fleet map.
- GPS signals older than 60 seconds are shown as stale/offline even if the last database record still says `isActive: true`.
- Firebase `onDisconnect` registers a COMPLETE offline record after the first successful GPS write. This satisfies the database validation rule that requires a complete bus record.
- Last update age and GPS accuracy are shown in the student/management views.
- Bus IDs are normalized consistently (trimmed, uppercase, spaces changed to hyphens).
- Anonymous Firebase Authentication remains enabled silently for development; there is no login screen.

## 1. Requirements and local setup

Use Node.js 22+.

```bash
npm ci
```

Copy `.env.example` to `.env` on Windows PowerShell:

```powershell
Copy-Item .env.example .env
```

Add your restricted Google Maps browser key to `VITE_GOOGLE_MAPS_API_KEY` and your Firebase web configuration to the `VITE_FIREBASE_*` values. Keep `.env` private; it is ignored by Git.

Start the app:

```bash
npm run dev
```

## 2. Firebase Authentication

In Firebase Console → Authentication → Sign-in method, enable **Anonymous**. Each browser/device receives a temporary Firebase identity without a visible login screen. Portal switching is only a development convenience, not real access control.

## 3. Publish Realtime Database rules

Open Firebase Console → Realtime Database → Rules. Replace the rules with the contents of `database.rules.json`, then click **Publish**.

Important: Phase 3 management reads the parent path `liveLocations` to receive all bus records. The rules therefore include `.read: "auth != null"` at `liveLocations`. This permits any authenticated anonymous client to enumerate all live bus records. It is acceptable only for this development stage. Before real deployment, implement actual accounts and rules that restrict drivers to their assigned bus, students to permitted buses/routes, and management to authorized fleet access.

The rules validate latitude, longitude, accuracy, timestamps and active status. They do not provide production authorization by role.

## 4. Test synchronization with two or three devices

1. On the driver's phone/browser, open the app and select **Driver Portal → Live Tracking**.
2. Enter a bus ID such as `BUS-01`, click **Start live tracking**, and allow location permission. Keep the page open during the trip.
3. On another device/browser, select **Student Portal → Track My Bus**, enter exactly the same bus ID, and wait for the first GPS update. The map should move without refreshing.
4. On a third browser (or another session), select **Management Portal → Live Fleet**. It should show all buses that have reported GPS.
5. Stop tracking on the driver device. The bus should become offline. If the driver browser/device disconnects unexpectedly, Firebase `onDisconnect` writes an offline record. If updates simply stop, the app marks the signal stale after 60 seconds.

Use the driver's phone when possible because most laptops do not have dedicated GPS hardware. Browser geolocation requires a secure context: localhost is allowed, but a phone opening an `http://192.168...` LAN address may block GPS. Use HTTPS hosting or a secure tunnel for cross-device GPS tests.

## 5. Build and deploy

```bash
npm run typecheck
npm run build
```

For GitHub Actions, add the Google Maps key as a repository secret and Firebase `VITE_FIREBASE_*` values as Actions variables. GitHub Pages is static hosting; Firebase provides the real-time backend.

## 6. Still pending

- Management CRUD for buses, routes and stops.
- Actual driver-to-bus and student-to-route assignment records.
- Pickup request and notice feeds.
- Real sign-in, role authorization and production-grade database rules.
- Background location reliability on mobile. Browser GPS may pause when the page is backgrounded or the operating system suspends it.
