# Huddle Wall sign-in

Set HUDDLE_WALL_SECRET on both the private kiosk and Family Huddle with the same randomly generated value (openssl rand -hex 32). Store it outside the build context. Keep the Docker network private. Use More → Security → Link Huddle Wall. Scan a photo or enter the eight digits shown on the kiosk and explicitly approve. Only link a display under your control. Everyone in front of it can see and edit shared plans and lists.

The phone reads images locally with jsQR 1.4.0 (Apache 2.0, public/jsQR.LICENSE). No image is uploaded. The code expires in three minutes. Unlink from Security. Device grants are kept in memory, limited to wall operations, and tied to the approving session for at most 30 days. Service restarts require pairing again.

## Shared meal planning

Use Meal plan in the sidebar or More → Meal plan on mobile. A shared entry belongs to one calendar date. Saved meal names are remembered even after the date is cleared or edited. Matching is case-insensitive, with prefix matches first. SQLite tables meal_plan and meal_history are included in the household backup. The member and paired-wall API exposes GET and PUT /api/meals. Clients send the last seen version or null on creation. Keep public/meals.js and public/meals.css in sync with the wall files.

## Huddle Snap

Open /snap to enter a daily photo, vote or edit any date. Photos are resized and re-encoded as JPEG in the browser. The separate snap.sqlite store in HUDDLE_DATA_DIR is outside the household backup rotation. Photos and captions expire 12 days after upload. Cleanup runs at startup, on access and every minute. Prompts, entries and votes remain for scoring. The paired display acts as the account that paired it.

## Shared holiday planner

The app and paired wall share /api/holidays. Each calendar year has independent roles, working weekdays, optional allowances and extra non-working dates. Annual leave uses one day per unique working date, excluding configured days off and day-off reminders. Bank holidays need entering as extra days off. Partial days are not inferred from timed events. Family holidays indicate time together without deducting annual leave. Record annual leave separately if needed. Existing school imports are recognised by their source notes. Other multi-day entries stay on the regular calendar.
