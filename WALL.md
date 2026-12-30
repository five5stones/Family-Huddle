# Huddle Wall sign-in

Set HUDDLE_WALL_SECRET on both the private kiosk and Family Huddle with the same randomly generated value (openssl rand -hex 32). Store it outside the build context. Keep the Docker network private. Use More → Security → Link Huddle Wall. Scan a photo or enter the eight digits shown on the kiosk and explicitly approve. Only link a display under your control. Everyone in front of it can see and edit shared plans and lists.

The phone reads images locally with jsQR 1.4.0 (Apache 2.0, public/jsQR.LICENSE). No image is uploaded. The code expires in three minutes. Unlink from Security. Device grants are kept in memory, limited to wall operations, and tied to the approving session for at most 30 days. Service restarts require pairing again.
