import React from 'react';
import { Link } from 'react-router-dom';
import { APP_NAME, COMPANY_NAME, CONTACT_EMAIL, ENABLE_ADS, GA_ID } from '../config/env';
import { useConsent } from '../lib/consent';
import { notify } from '../lib/notify';

export const LEGAL_UPDATED = 'November 24, 2026';

export default function Privacy() {
  const { reset } = useConsent();
  return (
    <article className="legal prose">
      <h1>Privacy Policy</h1>
      <p className="muted">Last updated: {LEGAL_UPDATED}</p>
      <p>This policy explains what {APP_NAME} (operated by {COMPANY_NAME}, India) collects, why, and the choices you have. We keep it short on purpose.</p>

      <h2>1. Files you process</h2>
      <p>When you use a tool that runs on our server (for example background removal, video compression or document conversion), your file is uploaded only to perform that task. Tools request deletion of your files when you close them, and we do not use your files to train models, sell them or share them with advertisers. Tools marked “Works offline” process data entirely in your browser.</p>

      <h2>2. Information we collect</h2>
      <ul>
        <li><b>Technical data</b> such as browser type, device type, approximate region (from IP address) and error logs, used to run and secure the service.</li>
        <li><b>Messages you send us</b> through the contact form (name, email, message), used only to reply.</li>
        <li><b>On-device storage</b> (localStorage) for your theme, favourite and recent tools and your privacy choices. It never leaves your device.</li>
      </ul>
      <p>We do not require an account and do not ask for payment details.</p>

      <h2>3. Cookies, advertising and analytics</h2>
      {ENABLE_ADS ? (
        <>
          <p>{APP_NAME} is free thanks to advertising. We use <b>Google AdSense</b>. Google, as a third-party vendor, uses cookies to serve ads based on your visits to this and other websites. Google’s use of advertising cookies enables it and its partners to serve ads based on your visit to our site and/or other sites on the Internet.</p>
          <p>You can opt out of personalised advertising at <a href="https://adssettings.google.com" target="_blank" rel="noopener noreferrer">Google Ads Settings</a> or <a href="https://www.aboutads.info" target="_blank" rel="noopener noreferrer">aboutads.info</a>. See also <a href="https://policies.google.com/technologies/partner-sites" target="_blank" rel="noopener noreferrer">how Google uses data from sites that use its services</a>.</p>
        </>
      ) : (
        <p>When advertising is enabled on {APP_NAME} we use Google AdSense. Google, as a third-party vendor, uses cookies to serve ads based on your visits to this and other websites, and you can opt out of personalised advertising at <a href="https://adssettings.google.com" target="_blank" rel="noopener noreferrer">Google Ads Settings</a>.</p>
      )}
      {GA_ID && <p>We use Google Analytics 4 with IP anonymisation to understand which tools are useful. It loads only if you allow analytics.</p>}
      <p><button type="button" className="btn btn-ghost" onClick={() => { reset(); notify.info('Your cookie choices were reset. Pick again in the banner.'); }}>Change cookie preferences</button></p>

      <h2>4. Legal bases and your rights</h2>
      <p>Depending on where you live (for example the EU/UK under GDPR or India under the DPDP Act) you may have the right to access, correct or delete your data, to object to processing and to withdraw consent at any time. Contact us and we will respond within a reasonable time.</p>

      <h2>5. Retention</h2>
      <p>Uploaded files are deleted after processing or when you close the tool, and in any case by automatic clean-up. Contact messages are kept as long as needed to answer you. Server logs are kept for a limited period for security and debugging.</p>

      <h2>6. Children</h2>
      <p>{APP_NAME} is not directed to children under 13 and we do not knowingly collect their personal data.</p>

      <h2>7. Third parties</h2>
      <p>We rely on hosting and infrastructure providers (for example Vercel for the website), Google for ads and optional analytics, and Google Fonts for typefaces. They process data under their own policies.</p>

      <h2>8. Changes</h2>
      <p>We may update this policy and will change the date above. Material changes will be announced on the <Link to="/community#roadmap">community page</Link>.</p>

      <h2>9. Contact</h2>
      <p>Questions about privacy? {CONTACT_EMAIL ? <>Email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> or u</> : 'U'}se the <Link to="/community#contact">contact form</Link>.</p>
    </article>
  );
}
