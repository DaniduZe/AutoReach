import Jimp from "jimp";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { calcYearsOfService } from "./age.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export async function generateAnniversaryFlyer({ name, joinedDate, pictureUrl }) {
    const width = 1080;
    const height = 1080;

    try {
        // Use anniversary template if available, else fall back to birthday template
        const anniversaryBgPath = path.join(__dirname, "..", "templates", "Anniversary (Flyer).jpg");
        const birthdayBgPath = path.join(__dirname, "..", "templates", "Birthday  (Flyer).jpg");
        const bgPath = fs.existsSync(anniversaryBgPath) ? anniversaryBgPath : birthdayBgPath;

        const background = await Jimp.read(bgPath);
        background.cover(width, height);

        // Try loading user photo
        let avatar;
        const avatarSize = 300;
        try {
            if (pictureUrl) {
                let localPath = pictureUrl;
                if (pictureUrl.startsWith("/uploads")) {
                    localPath = path.join(__dirname, "..", "..", pictureUrl);
                } else if (!path.isAbsolute(pictureUrl)) {
                    localPath = path.join(__dirname, "..", "..", pictureUrl);
                }
                avatar = await Jimp.read(localPath);
                avatar.cover(avatarSize, avatarSize).circle();
            }
        } catch (e) {
            console.warn("⚠️ Failed to load user picture for anniversary flyer:", e.message);
        }

        const fontName = await Jimp.loadFont(Jimp.FONT_SANS_64_BLACK);

        // Place avatar (centered)
        if (avatar) {
            const scale = 1.3;
            const finalSize = Math.round(avatarSize * scale);
            const avatarScaled = avatar.clone().cover(finalSize, finalSize);
            const x = Math.round(width / 2 - finalSize / 2);
            const y = Math.round(height / 2 - finalSize / 2);
            background.composite(avatarScaled, x, y);
        }

        // Add name
        background.print(
            fontName,
            0,
            height / 2 + 180,
            { text: name, alignmentX: Jimp.HORIZONTAL_ALIGN_CENTER },
            width
        );

        // Add years of service
        const years = joinedDate ? calcYearsOfService(joinedDate) : null;
        if (years !== null && years > 0) {
            const yearLabel = `${years} Year${years === 1 ? '' : 's'} with Us!`;
            background.print(
                fontName,
                0,
                height / 2 + 265,
                { text: yearLabel, alignmentX: Jimp.HORIZONTAL_ALIGN_CENTER },
                width
            );
        }

        // Save flyer
        const outDir = "flyers";
        if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
        const filename = `anniv-${Date.now()}-${name.replace(/\s+/g, "_")}.png`;
        const outPath = path.join(outDir, filename);

        await background.writeAsync(outPath);
        console.log("✅ Anniversary flyer generated:", outPath);
        return outPath;
    } catch (err) {
        console.error("❌ Error generating anniversary flyer:", err);
        throw err;
    }
}
