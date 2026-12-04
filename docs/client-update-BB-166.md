# Client update — BB-166: Biometric Data Policy page (revised text)

**Server:** no change. **Mobile:** none. **Web:** replace the text of the Legal → Biometric Data Policy page with the version below.
**Status:** draft for legal review. Have counsel read it before it goes live, especially sections 2, 3, 5 and 8.

## What changed from the current page, and why
| # | Change | Why |
|---|---|---|
| 1 | Section 1 names the California Consumer Privacy Act (CCPA) along with Illinois BIPA, plus "similar laws" | Our users are mostly in California. Illinois stays because it's the strictest law. |
| 2 | Section 2 says "we don't create or use biometric identifiers" instead of "we don't collect biometric information" | Under the CCPA (Civ. Code §1798.140(c)), a face image *from which* a faceprint *can* be extracted may count as biometric information even if no faceprint is made. BIPA excludes photos; the CCPA may not. |
| 3 | Phone fingerprint/face unlock: "we never receive … or the result of the check" | The phone's unlock only opens the sign-in already saved on the phone; the server isn't told a check happened. |
| 4 | Section 3 says punch photos may count as biometric information under some laws and are treated that way, and that they aren't used to uniquely identify anyone | Honest under the CCPA. Since we never identify anyone from them, they shouldn't count as "sensitive personal information" under CPRA. |
| 5 | New section 4: signatures in forms (BB-158) | Patient/representative signatures are stored as images only. No pen speed, pressure or timing is recorded, which is what would make a signature biometric. |
| 6 | Sharing (section 6) stays narrow: no other employer, no marketing or analytics partners | California Labor Code §1051 limits passing on employee photos required by an employer. |
| 7 | Section 5 (employer's duties) mentions California notice at collection | Under the CCPA the employer is usually the "business" and BizSolutions the "service provider". |

Effective date: the "Last updated" date is the day the page goes live.

---

## Page text (paste as-is; headings = the "On this page" list)

**Legal**
# Biometric Data Policy
Last updated [publish date]

**On this page:** About this policy · Biometric identifiers · Photos taken at punches · Signatures in forms · Your employer's responsibilities · Sharing · Security · If this changes · Changes to this policy · Contact us

### 1. About this policy
This policy explains how BizBuddy, provided by BizSolutions LLC ("we", "our", "us"), treats biometric information. It applies alongside our Privacy Policy.

"Biometric information" here means biometric identifiers and biometric information as defined by laws such as the California Consumer Privacy Act (CCPA), the Illinois Biometric Information Privacy Act, and similar laws. Examples include a scan of face or hand geometry, a fingerprint, a voiceprint, a retina or iris scan, and images from which such an identifier could be extracted.

### 2. Biometric identifiers
BizBuddy doesn't scan or measure anyone's face, fingerprint, hand, voice or eyes. It doesn't create faceprints or other templates, and it doesn't use any biometric information to identify anyone.

If you use your phone's fingerprint or face unlock to open the BizBuddy app, that check happens entirely on your phone and only unlocks your saved sign-in. We never receive your fingerprint, your face, or the result of the check.

### 3. Photos taken at punches
Your employer can choose to have a photo taken when you clock in or out, as a record of that punch. Under some laws, including California's, a photo of a face can count as biometric information, so we treat these photos with the same care. These photos:
- Are taken only while your employer has the feature turned on, and only when you punch.
- Are used only as a record of that punch.
- Can be seen only by people your employer authorizes to review punches.
- Are never used to identify you automatically, and no faceprint or other template is made from them.
- Are deleted automatically within 90 days after they're taken.

### 4. Signatures in forms
Some forms your employer uses may ask a patient or their representative to sign on screen. These signatures:
- Are stored as a picture of the signature only. We don't record how the signature was made, such as pen speed, pressure or timing, and we don't use signatures to identify anyone automatically.
- Are kept with the form they belong to, as part of your employer's records.
- Can be seen only by people your employer authorizes to view those forms.

### 5. Your employer's responsibilities
An employer that turns on punch photos, signature capture or any similar feature is responsible for:
- Telling employees and other people involved in writing, before or when the information is collected, what is collected, why, and for how long, as California law and other applicable laws require.
- Getting written consent where the law requires it.
- Keeping its own policy for this information that meets the laws that apply to it.
- Telling us when it starts or stops using the feature.

For this information, we act on your employer's behalf as its service provider.

### 6. Sharing
We don't sell, lease, trade or share these photos or signatures for advertising, and we don't otherwise profit from them. We share them only with:
- Your employer.
- Service providers that help us run BizBuddy, who may use them only for that purpose.
- Authorities, when the law, a valid warrant or a court order requires it.

### 7. Security
We protect these photos and signatures with reasonable care, in a way that is at least as protective as how we handle other sensitive personal information.

### 8. If this changes
If BizBuddy ever creates or uses biometric identifiers, we'll update this policy before we do. Where the law requires it, we'll get written consent first. We'll permanently destroy that information once its purpose has been met, or within three years of a person's last use of BizBuddy, whichever comes first.

### 9. Changes to this policy
When we change this policy, we'll update the "Last updated" date at the top of this page.

### 10. Contact us
For questions about this policy, contact:

BizSolutions LLC
1900 Camden Avenue, Suite 101
San Jose, CA 95124, USA
Email: info@bizsolutions.us
Phone: +1 833-249-7418

---

## Notes for the client side (not on the page)
- The page leaves out vendor, storage and internal-rule details on purpose (no AWS/S3, no "hidden after approval", no forms-mode rule). Keep it that way.
- Don't promise automatic deletion for signatures: today they are **not** auto-deleted (BB-158 decision). If that changes, update section 4.
- Today supervisors can view punch photos for the whole company (BB-141 open question). Section 3's wording ("people your employer authorizes") covers that either way.
- Outside this page (for BizSolutions/counsel): client contracts or terms should include CCPA service-provider wording, and the patient-signature data ties into the HIPAA/BAA question flagged under BB-158.
