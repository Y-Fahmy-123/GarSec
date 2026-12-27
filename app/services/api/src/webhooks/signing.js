// The secret that signs one endpoint's deliveries (SC-WHK-1.2). It's made from the
// service's own key and a random salt, so the database never holds it: the API makes it
// once, to show it, and the worker makes it again to sign (src/webhooks.py there).
import { createHmac } from "node:crypto";

export const signingSecret = (key, salt) =>
  `whsec_${createHmac("sha256", key).update("duebird webhook v1\0").update(salt).digest("base64url")}`;
