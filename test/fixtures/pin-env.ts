// Imported first by tests that compare whole frames: one color depth and one time zone everywhere.
import { setCapabilities } from "@earendil-works/pi-tui";

process.env.TZ = "UTC";
setCapabilities({ images: null, trueColor: true, hyperlinks: false });
