import cron from 'node-cron';
import dayjs from 'dayjs';
import User from '../models/User.js';
import { generateAnniversaryFlyer } from './anniversaryFlyerGenerator.js';
import { sendAnniversaryEmail } from './emailService.js';
import { calcYearsOfService } from './age.js';

export function startAnniversaryJob() {
    const tz = process.env.TIMEZONE || 'Asia/Colombo';
    // 0 0 * * *
    // * * * * *
    cron.schedule('0 0 * * *', async () => {
        const now = dayjs().tz ? dayjs().tz(tz) : dayjs();
        const m = now.month();
        const d = now.date();

        const users = await User.find({ joinedDate: { $exists: true, $ne: null } });
        const todaysAnniversaries = users.filter(u => {
            const jd = dayjs(u.joinedDate);
            return jd.month() === m && jd.date() === d;
        });

        console.log('Anniversary Job: Found', todaysAnniversaries.length, 'work anniversaries today.');

        const allUsers = await User.find({});
        const ccEmails = Array.from(new Set(allUsers.map(u => u.email).filter(Boolean)));

        for (const user of todaysAnniversaries) {
            try {
                const years = calcYearsOfService(user.joinedDate);
                // Only send on anniversary years (>= 1 year)
                if (years < 1) {
                    console.log(`Skipping ${user.name} — less than 1 year of service.`);
                    continue;
                }

                const flyerPath = await generateAnniversaryFlyer(user);

                const maxAttempts = 3;
                let attempt = 0;
                let sent = false;
                let lastError = null;

                const suffix = years === 1 ? 'Year' : 'Years';
                const payload = {
                    to: user.email,
                    bcc: ccEmails,
                    subject: `🎉 Happy ${years}-${suffix} Work Anniversary, ${user.name}!`,
                    text: `Dear ${user.name},\n\nCongratulations on ${years} incredible ${suffix.toLowerCase()} with us! Thank you for your dedication and hard work. We truly appreciate everything you bring to the team.\n\nPlease find your personalized anniversary flyer attached. Here's to many more years together! 🎊`,
                    flyerPath
                };

                while (attempt < maxAttempts && !sent) {
                    attempt++;
                    try {
                        await sendAnniversaryEmail(payload);
                        sent = true;
                        console.log('Sent anniversary email to', user.email, 'on attempt', attempt);
                    } catch (err) {
                        lastError = err;
                        console.warn(`Attempt ${attempt} failed to send anniversary email to ${user.email}:`, err && err.message ? err.message : err);
                        if (attempt < maxAttempts) {
                            const delayMs = 1000 * Math.pow(2, attempt - 1); // 1s, 2s, 4s
                            await new Promise(res => setTimeout(res, delayMs));
                        }
                    }
                }

                if (!sent) {
                    throw lastError || new Error('Failed to send anniversary email after retries');
                }
            } catch (e) {
                console.error('Error sending anniversary email:', e.message);
            }
        }

        console.log(`Checked work anniversaries for ${now.format('YYYY-MM-DD')}. Found ${todaysAnniversaries.length}.`);
    }, { timezone: tz });
}
