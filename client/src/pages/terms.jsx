import React from 'react';
import { Link } from 'react-router-dom';
import { APP_NAME, COMPANY_NAME, CONTACT_EMAIL } from '../config/env';
import { LEGAL_UPDATED } from './privacy';

export default function Terms() {
  return (
    <article className="legal prose">
      <h1>Terms of Use</h1>
      <p className="muted">Last updated: {LEGAL_UPDATED}</p>
      <p>By using {APP_NAME}, operated by {COMPANY_NAME}, you agree to these terms. If you do not agree, please do not use the service.</p>

      <h2>1. The service</h2>
      <p>{APP_NAME} provides free online tools for working with files. We may change, suspend or remove tools at any time and may apply fair-use limits (such as file size and request rate) to keep the service available to everyone.</p>

      <h2>2. Your content</h2>
      <p>You keep all rights to the files you process. You confirm that you have the right to use them and that they do not violate any law or anyone’s rights. You grant us permission only to process your files as needed to deliver the result you asked for.</p>

      <h2>3. Acceptable use</h2>
      <ul>
        <li>Do not process content that is illegal, infringing, abusive or that exploits or endangers minors.</li>
        <li>Download videos or media only when you own them or have permission, and respect the terms of the source website.</li>
        <li>Do not attempt to disrupt, overload, scrape at scale, reverse engineer or gain unauthorised access to the service.</li>
        <li>Do not use the service to create malware, deceptive deepfakes or to harass others.</li>
      </ul>

      <h2>4. Advertising</h2>
      <p>The service is supported by advertising. Please do not click ads artificially or use tools that interfere with ad delivery in a way that harms the service’s funding.</p>

      <h2>5. No warranty</h2>
      <p>The tools are provided “as is” and “as available”. Results (for example AI output, translations or conversions) may contain errors, so check important results before relying on them. Keep your own copies of your files.</p>

      <h2>6. Limitation of liability</h2>
      <p>To the maximum extent permitted by law, {COMPANY_NAME} is not liable for indirect, incidental or consequential damages, or for loss of data or profits, arising from your use of the service.</p>

      <h2>7. Open source</h2>
      <p>Parts of {APP_NAME} are developed in the open. Their source licence applies to the code; these terms apply to your use of the hosted service. The {APP_NAME} name and logo remain the property of {COMPANY_NAME}.</p>

      <h2>8. Termination</h2>
      <p>We may restrict or end access for anyone who breaks these terms. You can stop using the service at any time.</p>

      <h2>9. Governing law</h2>
      <p>These terms are governed by the laws of India. Disputes will be handled by the competent courts in India, unless mandatory consumer law in your country says otherwise.</p>

      <h2>10. Changes and contact</h2>
      <p>We may update these terms and will change the date above. Questions? {CONTACT_EMAIL ? <>Email <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> or u</> : 'U'}se the <Link to="/community#contact">contact form</Link>. See also our <Link to="/privacy">Privacy Policy</Link>.</p>
    </article>
  );
}
