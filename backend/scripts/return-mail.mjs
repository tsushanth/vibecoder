// Return email tools. Nothing here is run by the server.
//
//   node scripts/return-mail.mjs preview [outDir]
//       Renders both campaigns with SAMPLE data (no database, no network, no key, no real person) to outDir (default: a new folder
//       under the system temp directory) and prints the template fingerprint. This is what the owner reads and approves.
//
//   node scripts/return-mail.mjs run <lapsed_visits|lapsed_edit>
//       One run of the service with the environment as it is: RETURN_MAIL_MODE=off does nothing, dry_run writes the files for the
//       real candidates (reads the database, sends nothing), send needs everything listed in services/returnMail.js. Needs the
//       database environment (SUPABASE_URL and the service key). Prints counts only.
//   node scripts/return-mail.mjs rehash
//       After a hash key rotation (RETURN_MAIL_HASH_KEY_PREVIOUS set): moves suppression rows whose person still has an address to the
//       current key. Prints counts only.
import { mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderReturnMail, templateFingerprint, templateIsPlaceholder } from '../lib/returnMailTemplate.js';
import { RETURN_CAMPAIGNS } from '../lib/appEvents.js';

const [cmd, arg] = process.argv.slice(2);

if (cmd === 'preview') {
    const dir = arg || mkdtempSync(join(tmpdir(), 'vibebuild-return-mail-preview-'));
    mkdirSync(dir, { recursive: true });
    const links = { open: 'https://example.test/api/return-mail/c/SAMPLE-TOKEN', unsubscribe: 'https://example.test/api/return-mail/unsubscribe?t=SAMPLE-TOKEN' };
    for (const campaign of RETURN_CAMPAIGNS) {
        const m = renderReturnMail({ campaign, visits: 7, links });
        writeFileSync(join(dir, `${campaign}.html`), m.html);
        writeFileSync(join(dir, `${campaign}.txt`), `Subject: ${m.subject}\n\n${m.text}`);
    }
    console.log(`Rendered ${RETURN_CAMPAIGNS.length} sample messages to ${dir}`);
    console.log(`Template fingerprint: ${templateFingerprint()}`);
    console.log(templateIsPlaceholder() ? 'The wording is still a PLACEHOLDER: sending is refused until it is replaced and approved.' : 'The wording has no placeholder marker.');
} else if (cmd === 'run' && RETURN_CAMPAIGNS.includes(arg)) {
    const { returnMail } = await import('../services/returnMailInstance.js');
    const r = await returnMail.run({ campaign: arg });
    console.log(JSON.stringify(r, null, 2));
    process.exit(0);
} else if (cmd === 'rehash') {
    const { returnMail } = await import('../services/returnMailInstance.js');
    console.log(JSON.stringify(await returnMail.rehashSuppressions(), null, 2));
    process.exit(0);
} else {
    console.error('usage: return-mail.mjs preview [outDir] | run <lapsed_visits|lapsed_edit> | rehash');
    process.exit(2);
}
