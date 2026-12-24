// Everything the driver signs. Used by BOTH the application page (shown on screen) and the `apply`
// Edge Function (which stores this same wording with the signature), so the two can never differ.
// If any wording changes, change `version` too. Signed applications keep the wording they were signed with.
//
// Why these are four separate documents:
//  - The Fair Credit Reporting Act wants the background-check disclosure in a document with nothing else in it
//    (a liability release in the same document can make the consent invalid).
//  - FMCSA wants the PSP form word for word, on its own.
import { PSP_BODY } from "./psp.js";

export const LEGAL = [
  {
    doc: "background", version: "2026-12-23",
    title: "Background Check Disclosure and Authorization",
    title_ar: "إفصاح وتفويض بفحص الخلفية",
    body: `DISCLOSURE

FAST HAWKS LLC may obtain consumer reports (background reports) about you from a consumer reporting agency for employment purposes, including deciding whether to hire, contract with, or keep you as a driver.

These reports may include your criminal history, driving record, employment history, education and license verification, and identity verification.

AUTHORIZATION

I have read this disclosure. I authorize FAST HAWKS LLC to obtain consumer reports about me for employment purposes, now and, where the law allows, at any time while I work with the company.`,
    body_ar: `إفصاح

يجوز لشركة FAST HAWKS LLC الحصول على تقارير عنك (تقارير خلفية) من وكالة تقارير المستهلكين لأغراض التوظيف، بما في ذلك اتخاذ قرار توظيفك أو التعاقد معك أو استمرار عملك كسائق.

قد تشمل هذه التقارير سجلك الجنائي، وسجل القيادة، وتاريخك الوظيفي، والتحقق من التعليم والرخصة، والتحقق من الهوية.

تفويض

لقد قرأت هذا الإفصاح. وأفوّض شركة FAST HAWKS LLC بالحصول على تقارير المستهلكين عني لأغراض التوظيف، الآن، وفي أي وقت خلال عملي مع الشركة حيثما يسمح القانون بذلك.`
  },
  {
    doc: "psp", version: "FMCSA 2/11/2016",
    title: "IMPORTANT DISCLOSURE REGARDING BACKGROUND REPORTS FROM THE PSP Online Service",
    title_ar: null, body_ar: null,
    body: PSP_BODY
  },
  {
    doc: "safety", version: "2026-12-23",
    title: "Driving Record, Safety History, and Drug & Alcohol Authorization",
    title_ar: "تفويض بسجل القيادة وتاريخ السلامة وفحوص المخدرات والكحول",
    body: `1. DRIVING RECORD. I authorize FAST HAWKS LLC to obtain my motor vehicle record (MVR) from any state where I have held a license, before I start and each year while I drive for the company.

2. PREVIOUS EMPLOYERS. I authorize my previous employers from the past three (3) years to release to FAST HAWKS LLC my employment dates, accident history, and safety performance history, as required by 49 CFR 391.23.

3. DRUG AND ALCOHOL RECORDS. I authorize my previous DOT-regulated employers from the past three (3) years to release to FAST HAWKS LLC my DOT drug and alcohol testing information under 49 CFR 40.25 and 391.23, including alcohol tests of 0.04 or higher, verified positive drug tests, refusals to test, other violations of DOT drug and alcohol rules, and return-to-duty records.

4. FMCSA DRUG & ALCOHOL CLEARINGHOUSE. I consent to FAST HAWKS LLC running limited queries of the FMCSA Drug & Alcohol Clearinghouse about me, more than once, from today until my work with the company ends. If a limited query shows that information about me exists, I understand that I must give a separate consent inside the Clearinghouse for a full query. If I refuse, I cannot drive or perform other safety-sensitive work.

5. TESTING. I understand that I must pass a DOT pre-employment drug test before I drive, and that I may be tested later as DOT rules require.

6. MY RIGHTS. I have the right to review the information that previous employers provide, to have errors corrected by the previous employer, and to attach a rebuttal statement if we do not agree. To review it, I must ask in writing no later than 30 days after I start work or am told I was not hired.`,
    body_ar: `1. سجل القيادة. أفوّض شركة FAST HAWKS LLC بالحصول على سجل قيادتي (MVR) من أي ولاية حصلت فيها على رخصة، قبل بدء العمل وكل سنة أثناء قيادتي للشركة.

2. أصحاب العمل السابقون. أفوّض أصحاب العمل السابقين خلال السنوات الثلاث (3) الماضية بتزويد شركة FAST HAWKS LLC بتواريخ عملي وسجل حوادثي وسجل أدائي في السلامة، وفقًا للمادة 49 CFR 391.23.

3. سجلات المخدرات والكحول. أفوّض أصحاب العمل السابقين الخاضعين لوزارة النقل (DOT) خلال السنوات الثلاث (3) الماضية بتزويد شركة FAST HAWKS LLC بمعلومات فحوص المخدرات والكحول الخاصة بي بموجب 49 CFR 40.25 و391.23، بما في ذلك فحوص الكحول بنسبة 0.04 أو أعلى، ونتائج فحوص المخدرات الإيجابية المؤكدة، ورفض الخضوع للفحص، وأي مخالفات أخرى لقواعد وزارة النقل، وسجلات العودة إلى العمل.

4. مركز معلومات المخدرات والكحول (FMCSA Clearinghouse). أوافق على أن تجري شركة FAST HAWKS LLC استعلامات محدودة عني في مركز المعلومات، أكثر من مرة، من اليوم وحتى انتهاء عملي مع الشركة. وإذا أظهر الاستعلام المحدود وجود معلومات عني، أفهم أنه يجب عليّ إعطاء موافقة منفصلة داخل موقع المركز لإجراء استعلام كامل. وإذا رفضت، فلا يمكنني القيادة أو أداء أي عمل آخر يتعلق بالسلامة.

5. الفحوص. أفهم أنه يجب عليّ اجتياز فحص المخدرات المطلوب من وزارة النقل قبل القيادة، وأنه قد يتم فحصي لاحقًا وفقًا لقواعد وزارة النقل.

6. حقوقي. يحق لي مراجعة المعلومات التي يقدمها أصحاب العمل السابقون، وطلب تصحيح الأخطاء من صاحب العمل السابق، وإرفاق رد مكتوب إذا لم نتفق. ولمراجعتها يجب أن أطلب ذلك كتابةً خلال 30 يومًا من بدء العمل أو من إبلاغي بعدم التوظيف.`
  },
  {
    doc: "agreement", version: "2026-12-23",
    title: "Applicant Agreement and Release",
    title_ar: "إقرار المتقدم وإخلاء المسؤولية",
    body: `1. TRUE INFORMATION. Everything I provided is true and complete, and the documents are mine. False or missing information may end my application or my work with the company.

2. NO PROMISE OF WORK. This application is not a job offer or a contract. FAST HAWKS LLC may accept or decline it for any lawful reason. I may not drive for the company until I am approved and told to start.

3. MY RESPONSIBILITY. I am responsible for keeping my CDL and medical card valid, for following traffic laws and DOT safety rules, and for telling the company right away about any accident, ticket, license suspension, or medical change. To the extent the law allows, I am responsible for tickets and fines caused by my own violations.

4. RELEASE OF LIABILITY. To the fullest extent the law allows, I release FAST HAWKS LLC, its owners, employees, and agents from claims arising from reviewing this application, lawfully checking my background, contacting my references and previous employers, or deciding not to hire me. The company is not responsible for my personal property or for costs I choose to spend on applying.

5. RIGHTS I KEEP. This release does not cover gross negligence or intentional wrongdoing, and does not take away any right that the law does not allow me to give up, including rights under workers' compensation, wage, discrimination, and credit reporting laws.

6. MY DOCUMENTS. I agree that FAST HAWKS LLC may securely store my information and document photos, and use them to review my application, meet DOT rules, and keep required records.

7. CONTACT. The company may call, text, or email me about this application.

8. ELECTRONIC SIGNATURE. I agree to sign electronically, and my electronic signature has the same effect as a handwritten one. I may ask the company for a paper copy, or to sign on paper instead.

9. LANGUAGE. The Arabic text is a translation to help me understand. If the two differ, the English text applies.`,
    body_ar: `1. صحة المعلومات. كل ما قدمته صحيح وكامل، والمستندات تخصني. وقد تؤدي المعلومات الخاطئة أو الناقصة إلى إنهاء طلبي أو عملي مع الشركة.

2. لا يوجد وعد بالعمل. هذا الطلب ليس عرض عمل ولا عقدًا. ويجوز لشركة FAST HAWKS LLC قبوله أو رفضه لأي سبب قانوني. ولا يجوز لي القيادة للشركة حتى تتم الموافقة عليّ وإبلاغي بالبدء.

3. مسؤوليتي. أنا مسؤول عن إبقاء رخصة القيادة التجارية (CDL) والبطاقة الطبية ساريتين، وعن الالتزام بقوانين المرور وقواعد السلامة لوزارة النقل، وعن إبلاغ الشركة فورًا بأي حادث أو مخالفة أو إيقاف للرخصة أو تغيير طبي. وإلى الحد الذي يسمح به القانون، أنا مسؤول عن المخالفات والغرامات الناتجة عن مخالفاتي الشخصية.

4. إخلاء المسؤولية. إلى أقصى حد يسمح به القانون، أُخلي مسؤولية شركة FAST HAWKS LLC ومالكيها وموظفيها ووكلائها من المطالبات الناتجة عن مراجعة هذا الطلب، أو فحص خلفيتي بشكل قانوني، أو الاتصال بالمراجع وأصحاب العمل السابقين، أو قرار عدم توظيفي. والشركة غير مسؤولة عن ممتلكاتي الشخصية أو عن التكاليف التي أختار إنفاقها على التقديم.

5. الحقوق التي أحتفظ بها. لا يشمل هذا الإخلاء الإهمال الجسيم أو الخطأ المتعمد، ولا يُسقط أي حق لا يسمح لي القانون بالتنازل عنه، بما في ذلك الحقوق بموجب قوانين تعويض العمال والأجور والتمييز وتقارير الائتمان.

6. مستنداتي. أوافق على أن تحفظ شركة FAST HAWKS LLC معلوماتي وصور مستنداتي بشكل آمن، وأن تستخدمها لمراجعة طلبي والالتزام بقواعد وزارة النقل وحفظ السجلات المطلوبة.

7. التواصل. يجوز للشركة الاتصال بي أو مراسلتي بالرسائل النصية أو البريد الإلكتروني بخصوص هذا الطلب.

8. التوقيع الإلكتروني. أوافق على التوقيع إلكترونيًا، ويكون لتوقيعي الإلكتروني نفس أثر التوقيع بخط اليد. ويمكنني أن أطلب من الشركة نسخة ورقية أو التوقيع على الورق بدلًا من ذلك.

9. اللغة. النص العربي ترجمة لمساعدتي على الفهم. وإذا اختلف النصان، يُعمل بالنص الإنجليزي.`
  }
];
