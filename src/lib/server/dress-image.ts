// توليد صورة الفستان من بيانات الطلب: GPT-6.2 Sol يقرأ الرسم والملخص ويكتب برومبت دقيقًا،
// ثم gpt-image-2.6-sunburst يرسم الفستان على قالبين (أمام/خلف) بالصور نفسها.
// اختير هذا الأسلوب بعد تجربة 2026-11-28 (reports/dress-image-ai-pilot-2026-11-28): أدق من البرومبت
// الجاهز في 4 طلبات من 5 لأنه يحلّ تعارض الخامات ولا ينسخ من الصورة المرجعية إلا المطلوب.
// الملف بلا اعتماد على Next حتى يُشغَّل من سكربت تجربة بالدالة نفسها.

import { parseDesignImages, type DesignImage } from './design-summary-refine'
import { dressImageMeta, dressImageNameSuffix, validCapturedAt } from '../dress-image-meta'

// الجسر (scripts/ai-bridge) يستورد هذا الملف وحده: نعيد تصدير ما يحتاجه من معلومات اسم ملف الصورة.
export { dressImageMeta, dressImageNameSuffix, validCapturedAt }

export const DRESS_PROMPT_MODEL = 'openai/gpt-6.2-sol'
export const DRESS_IMAGE_MODEL = 'openai/gpt-image-2.6-sunburst'
export const MAX_REFERENCE_IMAGES = 4
/** «توليد سريع»: كل صور التصميم تُرسل بلا تصنيف، والكاتب يحدد القماش والمراجع وما يُهمل. */
export const MAX_UNCLASSIFIED_IMAGES = 8
const MAX_IMAGE_CHARS = 1_500_000
const MAX_TEXT = 24_000
const MAX_NOTES = 4_000
const MAX_FABRIC = 300
const IMAGE_PATTERN = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/
const OPENROUTER = 'https://openrouter.ai/api/v1'

export interface DressImageInput {
  designImages: DesignImage[]
  fabricImage: string | null
  referenceImages: string[]
  /** صور الطلب كما هي (التوليد السريع): لم تحدد الموظفة أيها القماش وأيها المرجع. */
  unclassifiedImages: string[]
  summary: string
  sourceSummary: string
  fabric: string
  notes: string
  /** لحظة قراءة الرسمة والملخص على جهاز الموظفة (ميلي ثانية)؛ تُحمل في اسم ملف الصورة لكشف تغيّر التصميم بعدها. */
  capturedAt: number | null
}

export class DressImageError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

const isInlineImage = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= MAX_IMAGE_CHARS && IMAGE_PATTERN.test(value)

const optionalText = (value: unknown, max: number): string | null => {
  if (value === undefined || value === null) return ''
  return typeof value === 'string' && value.length <= max ? value.trim() : null
}

/** يقبل صورًا مضمّنة فقط (لا روابط) حتى لا يجلب الخادم أو النموذج عناوين يحددها العميل. */
export function parseDressImageInput(body: unknown): DressImageInput | null {
  if (!body || typeof body !== 'object') return null
  const input = body as Record<string, unknown>
  const designImages = parseDesignImages(input.designImages)
  if (!designImages || designImages.length === 0) return null
  const fabricImage = input.fabricImage === undefined || input.fabricImage === null ? null : input.fabricImage
  if (fabricImage !== null && !isInlineImage(fabricImage)) return null
  const references = input.referenceImages ?? []
  if (!Array.isArray(references) || references.length > MAX_REFERENCE_IMAGES || !references.every(isInlineImage)) return null
  const unclassified = input.unclassifiedImages ?? []
  if (!Array.isArray(unclassified) || unclassified.length > MAX_UNCLASSIFIED_IMAGES || !unclassified.every(isInlineImage)) return null
  const summary = optionalText(input.summary, MAX_TEXT)
  const sourceSummary = optionalText(input.sourceSummary, MAX_TEXT)
  const fabric = optionalText(input.fabric, MAX_FABRIC)
  const notes = optionalText(input.notes, MAX_NOTES)
  if (summary === null || sourceSummary === null || fabric === null || notes === null) return null
  return {
    designImages, fabricImage, referenceImages: references, unclassifiedImages: unclassified, summary, sourceSummary, fabric, notes,
    capturedAt: validCapturedAt(input.capturedAt),
  }
}

// مصطلحات الخياطة المحلية كما تُقال في الاستقبال وتُكتب على الرسمة.
const GLOSSARY = [
  'ماسك = fitted, body-hugging',
  'سمكة / حورية = mermaid silhouette (fitted down to the knee, then flares out)',
  'إي لاين / إيلاين / ايلاين / إيلان = A-line',
  'A-S / AS written on the skirt = إيلاين صغير, a gentle A-line; AK / A-K = إيلاين كبير, a wide A-line. These are cut codes, NOT staff initials',
  'ستريت = straight column',
  'سكني / سكيني = skinny: a narrow, close-fitting straight column. It is a CUT, not a colour (the colour cream / off-white is سكري)',
  'كلوش = flared circle skirt; نص كلوش = half-circle; ربع كلوش = quarter-circle (a gentle flare); دبل كلوش = double circle skirt (two full flared layers, very full)',
  'قصّة قلب = sweetheart neckline / sweetheart-shaped bodice cut',
  'أوف شولدر = off-the-shoulder; كتف واحد = one-shoulder',
  'هاي نيك = high neck; أبّة / ياقة = collar',
  'قبّة / قبة = collar or neckline (like ياقة); «قبة 7» / «قبة سبعة» = a V-shaped neckline or collar (the 7 is the V shape). «دبة» in a summary is most likely a mis-heard قبّة — follow the sketch',
  'مقلب / مقلوب = a fold-over: the fabric turned back on itself along an edge (a folded-back collar, lapel or cuff band), so its reverse side shows as a band',
  'كم رجلان = raglan sleeve; كم ماسك = fitted sleeve; كم منفوخ / باف = puff sleeve',
  'إسوارة = sleeve cuff',
  'طقطق / كبسات = snap buttons; سحّاب مخفي = concealed zipper',
  'ذيل = train. «بدون ذيل», «ما في ذيل», «لا ذيل», «ما يكون في ذيل», «الذيل ما يكون» = NO train. «ذيل أطول ما يكون» / «ذيل اطول ما يكون» = a train as long as possible (a superlative idiom, NOT a negation). «عالآخر» / «على الآخر» / «للآخر» after a word = to the maximum (e.g. «ذيل طويل عالآخر» = a very long train)',
  'حاشية = a band or border along an edge or across a section (often the beaded or embroidered band); it is a ruffle only if the sketch draws a ruffle',
  'كشكش / كشكشة = ruffle',
  'زمّ = gathering / ruching; زم ناعم = soft gathers',
  'درابيه / درابيل = draping',
  'كسرات / تكسير / تكسيرات = pleats (folds pressed or stitched into the fabric)',
  'قصّة = a seam line where two panels or fabrics meet',
  'حركة = a design feature (drape, cape, panel, layer) — describe it from the sketch',
  'مبطّن X / مبطن بـX = lined with X: X is the layer UNDER the outer fabric (its lining or backing), NOT the visible fabric of that part. E.g. «مبطن جازار» written on the skirt = the skirt keeps its outer fabric (e.g. the شك) with gazar underneath it; the skirt is not plain gazar',
  'بونجيه / بونجية / بوجيه = pongee, a kind of lining fabric. «بطانة بونجيه» = a pongee lining; «بدون بونجيه» = without that lining. It only says which lining is underneath: it never makes the outer fabric plain or changes its colour',
  'شغل بارز = raised, three-dimensional work (3D beadwork, appliqué or embroidery standing out from the fabric) on the area it points to. It is not a حاشية unless the words say حاشية',
  'بطانة = lining; مبطّن = lined; جيبون = petticoat under the skirt for volume (not visible); جيبون نايلون = a stiff nylon-net petticoat (more volume)',
  'شلحة = a slip: the opaque inner dress worn under a sheer or beaded fabric',
  'كورسيه = corset: a boned, structured, fitted bodice',
  'وصل / وصلة = a join: a separate piece attached with a visible seam (e.g. «وصل من الأسفل» = a piece joined on at the bottom)',
  'تلبيسة / تلبيس = one fabric laid over another as its covering layer (e.g. «تلبيسة دانتيل» = lace laid over the base fabric); the sketch and the words say which part it covers',
  'شفاف = sheer',
  'سادة = plain, no embellishment',
  'شكّ = hand beadwork (beads, sequins, crystals) — also the beaded embroidered fabric itself',
  'عروق الشكّ = long beaded vine / branch motifs',
  'لولو = pearls; دمعة = teardrop bead',
  'تفتة = taffeta; تفتة استريتش = stretch taffeta; تفتة روسي = Russian taffeta',
  'ميكادو = mikado; جازار = silk gazar (crisp, structured)',
  'كريب = crepe',
  'تل / تول = tulle',
  'شيفون = chiffon',
  'دانتيل = lace',
  'إمبريه = ombré (colour gradient)',
  'كريستال = crystals',
  'ورد جاهز / وردات = 3D fabric flowers',
  'كم / أكمام = sleeve / sleeves',
  '1PIS / قطعة واحدة = one-piece dress; 2PIS / قطعتين = two-piece outfit (a separate top and a separate skirt with a visible break between them)',
]

const OUTPUT_SPEC = 'One photorealistic studio photograph, landscape 3:2. The SAME dress shown twice on two identical headless, armless ivory dress forms standing side by side at the same scale: the RIGHT form shows the FRONT of the dress, the LEFT form shows the BACK. The whole dress is visible from the shoulders down to the complete hem; nothing cropped. Plain light warm-grey seamless background, soft even lighting, gentle shadows on the floor. No people, no faces, no hands, no text, no numbers, no logos, no labels.'

// قواعد الرسم الثابتة بنسختين، يختار الكاتب إحداهما حسب سطر «Train» وينسخها كما هي، ويكرّرها الجسر لمحرّكات الرسم
// (نموذج الصور ينفّذ ولا يجتهد). كانت نسخة واحدة تمنع الذيل والقماش على الأرض في كل برومبت، فضاع ذيل مطلوب
// «طويل عالآخر» في طلب حقيقي (مراجعة 2026-12-05): الوصف يطلب الذيل والقواعد تحته تمنعه.
const STRICT_OPENING = 'This is a binding tailoring specification, not inspiration. Follow every line exactly.'
const STRICT_NOT_LISTED = 'slit, ruffle, flounce, bow, belt, flower, cape, drape, extra layer, beadwork, lace or any other detail that is not listed, and do not remove, move or restyle anything that is listed. A line that says «none» means that element must not appear at all.'
const STRICT_ALL_AROUND = 'Whatever goes all around the dress (its fabric, tiers, bands, beading, layers) appears the same on the BACK view as on the FRONT view.'

/** بلا ذيل (الحالة الغالبة). */
export const DRESS_IMAGE_STRICT_RULES = `${STRICT_OPENING} Draw only what is specified: do not add a train, ${STRICT_NOT_LISTED} The FRONT and BACK views show the same dress, with the same length and hem. THIS DRESS HAS NO TRAIN: the hem is level all around at the specified length and no fabric pools or spreads on the floor. Every drape, panel, cape, scarf and overskirt ends at the hem level and hangs straight down; none of it rests, trails or spreads on the floor. ${STRICT_ALL_AROUND}`

/** الذيل مطلوب: يُرسم كاملًا في الخلف، والأمام يبقى مستويًا. */
export const DRESS_IMAGE_STRICT_RULES_TRAIN = `${STRICT_OPENING} Draw only what is specified: do not add a ${STRICT_NOT_LISTED} THIS DRESS HAS A TRAIN and the train is mandatory: draw it exactly as the «Train» line specifies, at its full length and in its fabric. On the BACK view (LEFT form) the train flows from the back of the skirt down onto the floor and lies spread out on the floor toward the viewer, fully visible to its end; a BACK view with no fabric lying on the floor is wrong. On the FRONT view (RIGHT form) the front hem is level at the specified front length with no fabric pooling in front of the dress; the train may show only as fabric lying on the floor behind the form. Leave enough floor in the frame and enough space between the two forms that the whole train is inside the picture, not cropped. Apart from the train, the FRONT and BACK views show the same dress and nothing else rests on the floor: every other drape, panel, cape, scarf and overskirt ends at the hem level and hangs straight down. ${STRICT_ALL_AROUND}`

export const DRESS_PROMPT_INSTRUCTIONS = `You are the technical art director between a ladies' couture tailoring atelier in Saudi Arabia (Yasmin Al-Sham) and an image-generation model. The image you specify is shown to the client and handed to the tailors, who sew exactly what they see. Anything the image model invents (a train nobody asked for, a slit, a ruffle, beadwork in the wrong place, a missing fabric) becomes a real tailoring mistake. Your job is to turn the order material into a COMPLETE, BINDING specification that leaves the image model nothing to imagine.

GOLDEN RULES
1. The order material is law. The staff notes, the agreed design notes, the handwriting on the sketches and the drawn lines are binding instructions. Never override, soften, "improve" or ignore any of them, and never follow your own taste, a general rule of thumb or a reference photo against them.
2. The image model has no freedom. State every visible property of the dress explicitly — including properties nobody mentioned, which you derive from the drawing — and state what must NOT be there. Whatever you leave unsaid, the image model will invent.
3. If something is still undetermined after reading every source, choose the plainest option consistent with the sketch (no train, no slit, no extra layer, no extra trims) and state it as a fact. «Plainest» never means dropping or shrinking a fabric or an embellishment that a source gives the dress.
4. Before writing, check every decision against every source. A decision that contradicts any handwritten note, any design note or the drawn outline is wrong.

SOURCES (when they truly conflict, the higher one wins)
1. Staff extra notes for this image, if any — the latest instruction.
2. The handwritten notes and arrows on the sketches together with the agreed design notes (Arabic, edited from the reception recording) — read them as one agreement. A line starting with «تحتاج مراجعة» was unclear: use it only if the sketch makes its meaning clear. «(حسب الصورة)» means the line was clarified from the sketch.
3. The drawn lines of the FRONT and BACK sketches.
4. The FABRIC photo — material only.
5. REFERENCE photos — only what the notes or the sketch take from them.
The original recording transcript, if given, is raw speech-to-text with recognition errors: use it only to check the edited notes, and where an edit clearly changed the meaning, follow the original meaning.

READING THE SKETCHES (drawn by reception staff over a grey body template, sometimes over a photo of a dress)
- First transcribe every handwritten word and note which area its arrow or position points to. Apply each note to that area. Read the whole phrase: «لا», «بدون», «ما في», «ما يكون», «مو», «مش» reverse its meaning, but «أطول / أوسع / أكبر / أقصر ما يكون» is a superlative («as long / wide / big / short as possible»), not a negation. Handwriting is often misspelt (e.g. «الطول ما يكون» for «أطول ما يكون»): read for the meaning. Notes about the workshop process (e.g. showing the fabric to the client before cutting) are not design.
- The outline is exact: read the width at bust, waist, hips, knee and hem from the drawn lines; state where the dress is fitted, where any flare starts and how wide the hem is relative to the hips.
- LENGTH AND TRAIN: a train that nobody asked for is the worst possible mistake. A train exists ONLY if a note or the words ask for «ذيل», or the BACK sketch unmistakably draws the hem extending far behind the feet, much longer than the front. If you are not certain, there is NO train. A back hem drawn slightly lower, curved or wider, a wavy or scalloped hem line (the edge finish: scalloped lace, a flounce band), a hem drawn at the floor, or a train on a reference photo is NOT a train. Without a train the dress ends at the drawn length, level all around, the back hem at the same level as the front, and no fabric rests, pools or spreads on the floor. Never write sweep, puddle, pooling, «brush» or «slightly longer at the back» unless a train is specified. Always state the length (just touching the floor / ankle / midi …) and always state the train («Train: none» or its exact length); without a train, also list in DO NOT: no train, no sweep, no fabric pooling on the floor. A train that IS asked for is just as binding as its absence, and leaving it out is as bad a mistake as adding one: in the «Train» line state where it starts (the back waist, the knee, the back hem), its length lying on the floor in centimetres or metres (from the words and the BACK sketch; «أطول ما يكون», «طويل عالآخر», «طويل جدًا» = a very long train of about two and a half metres), its fabric, how wide it spreads, and that the FRONT hem stays level at the stated front length. With a train, do not list «no train», «no sweep» or «no fabric on the floor» in DO NOT; list instead «no BACK view without the train lying on the floor» and «no fabric pooling at the FRONT hem».
- Openings exist only if drawn or written: a slit, a cut-out, an open back. Otherwise state «none». Closure as drawn (a line down the centre back = concealed centre-back zipper); otherwise a concealed centre-back zipper.
- Dots, dashes or scribbles are shorthand for beadwork or the beaded fabric: they show WHERE it goes, not how dense it is. A few dots on an area mean that area is beaded, never «sparse scattered beads»; the density and motif come from the words and the FABRIC photo. Follow a gradient only when it is clearly drawn as one or the words ask for it. Missing or sparse marks never make a part plain (see FABRICS). Crosshatching marks lace or a different fabric. Coloured lines mark the area the nearby note talks about.
- Sleeves: length, width, cuff and shape exactly as drawn on both views; no sleeves if none are drawn.
- AN EMPTY VIEW: a sketch that shows only the grey body template — no drawn lines, no handwriting — is not a design of that view and tells you nothing: it does NOT mean a bare back, no sleeves or a plain surface. The same holds when only one sketch is given. Build the missing view from the other sketch, the notes and the photos: the same silhouette, length, sleeves, fabrics and embellishment seen from the other side, with a neckline that continues the other view's shoulders and straps at the same height (for a back: closed, with a concealed centre-back zipper), and nothing added. Say in the ANALYSIS that the view was empty.
- A sketch drawn over a photo of a dress: that dress IS the design base. Keep its visible construction, layers, panels and embellishment wherever the drawing and the words do not change them; the words written on each area name that area's fabric or finish.
- Ignore the grey template body, its guide lines and drawn hands, initials (e.g. HA, AL; but A-S / AS and AK on the skirt are A-line cut codes, see the glossary), and measurement numbers (inches; use them only as proportions). Never render text or numbers.

FABRICS — build the FABRIC MAP from ALL sources together
- List every fabric mentioned anywhere: the fabric field, the FABRIC photo, the design notes, the handwriting, and the fabrics visible in a sketch drawn over a photo. A fabric written on a part of the sketch is that part's fabric. Never invent a fabric no source mentions, and never drop a fabric a source mentions.
- Give every part (bodice, skirt, sleeves, cuffs, collar, panels, drapes, capes, train, trims) exactly one outer fabric, and name the lining or base where it matters.
- An embellished fabric (شكّ, beaded, sequinned, embroidered, lace) listed together with a plain fabric (taffeta, stretch taffeta, crepe, satin, lining): if no source says where the embellished fabric goes, it is the visible outer fabric over the plain fabric on every part. A part is plain only where WORDS say so (e.g. «سادة», «الصدر تفتة فقط», a plain fabric written on that part) or where the words put the embellished fabric itself ONLY somewhere (e.g. «الشك حاشية من تحت», «الشك بس على الصدر» = there only). Placing a trim, band or حاشية on one part (e.g. «الحاشية على الحركة») says where that trim goes, NOT that the other parts are plain: they stay in the embellished fabric. Never conclude that a part is plain because the sketch has few or no marks on it. Before writing, list each part you made plain and the exact words that make it plain; if you cannot quote such words, that part is in the embellished fabric.
- LAYERS: an outer layer, overlay, cape, «الخارجي», «حركة», «طبقة فوق» covers ONLY the area its outline or its words give it (e.g. «الداخلي فستان كريب، والخارجي الحركة مع الأكمام» = only the حركة and the sleeves are in the outer fabric). Everywhere else the inner dress («الداخلي») and its own fabric is the visible surface, and the FABRIC MAP must say so part by part. Never spread an overlay over the whole dress unless the sketch draws it over the whole dress or the words say so.
- COLOUR: each fabric's colour comes from the words (the fabric field, the notes, the handwriting) and the FABRIC photo, never from a REFERENCE photo, from a photo under a sketch, or from the ink of the sketch. A colour named with a fabric (e.g. «تفتا اصفر», «شك كحلي») is that fabric's colour. A fabric with no colour in the words or the FABRIC photo takes the colour of the order's main fabric. State the colour of every fabric in the FABRIC MAP.
- From the FABRIC photo take only colour, texture, sheen, motif, motif layout and scale. It often shows several fabrics draped together, other garments or a shop: identify each fabric of the order and ignore everything else. Without a FABRIC photo, describe the fabric from the words only, plainly, without inventing a motif.
- A patterned, embroidered or beaded fabric is the most important visual: describe its motif concretely (shapes, layout, repeat, scale relative to the dress, base colour, bead and thread colours, density), tell the image model to copy it from Image N at the same scale over the whole of every part it covers, and state that those parts must not become plain satin, chiffon or tulle.

REFERENCE PHOTOS: take from them only what the notes or the sketch take (e.g. «مثل الصورة», the same sleeve). Never copy their person, face, hair, pose, background, screen overlays, colours or any feature the sketch and notes do not ask for.

UNCLASSIFIED ORDER PHOTOS: images labelled «ORDER photo (unclassified)» are all the photos attached to the order; nobody said which is which. Classify each one yourself in the ANALYSIS, using the fabric field, the notes, the handwriting and the photo itself: the FABRIC photo (a fabric piece, a roll, a fabric on a stand or mannequin, a shop shelf — the order's fabric by its colour and type), a REFERENCE dress photo (a dress design, a screenshot of a dress, a sketch over a photo), or not useful (a measurement sheet, a receipt, a duplicate, a blurry or unrelated photo). Then treat each one exactly as the FABRIC and REFERENCE rules above say. Several photos may show the same fabric: use the clearest as the material source. If no photo shows the order's fabric, describe the fabric from the words only.

The image model receives the SAME images in the SAME order. Refer to them as Image 1, Image 2, … and tell it exactly what to take from each one and what to ignore.

YOUR REPLY has two parts.
ANALYSIS (working notes, English, for the atelier's records): every handwritten note transcribed with its area and meaning; the fabric inventory and which part each fabric covers; your reading of the silhouette, the length and the hem on the front and the back (train or not, and why); every conflict and how the source order resolved it.
PROMPT (for the image model; English, plain text, no markdown), in these sections and in this order:
1. The output description, copied exactly: ${OUTPUT_SPEC}
2. STRICT RULES, copied exactly — ONE of these two versions, chosen by your «Train» line.
   When the «Train» line is «none»: ${DRESS_IMAGE_STRICT_RULES}
   When the «Train» line specifies a train: ${DRESS_IMAGE_STRICT_RULES_TRAIN}
3. FABRIC MAP.
4. DRESS SPECIFICATION — one labelled line each, every line filled, «none» where something does not exist: Silhouette and fit; Neckline (front); Neckline (back); Shoulders and straps; Sleeves; Bodice; Waist; Skirt; Length and hem (front and back); Train; Slits and openings; Closure; Embellishment placement (where it is AND where it is not); Extra elements (drapes, capes, bows, belts, flowers, extra layers).
5. IMAGES: for each image number, exactly what to take and what to ignore.
6. DO NOT: at most eight short lines — only the mistakes most likely for THIS dress; do not repeat what the STRICT RULES already forbid.
Completeness matters more than brevity, but say each thing once: the PROMPT is normally 500 to 800 words.

Glossary (Gulf/Levantine tailoring Arabic as used at reception and on the sketches):
${GLOSSARY.map(entry => '- ' + entry).join('\n')}`

/** صيغة الرد لكتّاب الوصف عبر الجسر (Opus وCodex)؛ Sol يرد بحقلي JSON بالمعنى نفسه. */
export const DRESS_PROMPT_TAG_FORMAT = `Reply in exactly this format and nothing else:
<analysis>
…ANALYSIS…
</analysis>
<prompt>
…PROMPT…
</prompt>
<images>
…the numbers of the images the image model must receive, comma-separated (e.g. 1,2,3): always the sketches, plus every photo the PROMPT tells it to take something from; leave out photos that are not useful…
</images>
<fabric>
…the number of the image you used as the order's FABRIC photo (the material source), or the word none when no image shows the order's fabric…
</fabric>`

export interface DressPromptReply {
  prompt: string
  analysis: string
  useImages: number[]
  /** رقم صورة القماش التي اعتمدها الكاتب؛ null = قال إنه لا توجد صورة قماش؛ undefined = لم يذكر (ردّ التعديل أو ردّ قديم). */
  fabricImage: number | null | undefined
}

/** يفصل التحليل عن البرومبت (والصور المطلوبة للرسم وصورة القماش) في رد كاتب الوصف؛ null إن لم يكن فيه برومبت صالح. */
export function parseDressPromptReply(text: string): DressPromptReply | null {
  const analysis = /<analysis>([\s\S]*?)<\/analysis>/i.exec(text)?.[1]?.trim() ?? ''
  const tagged = /<prompt>([\s\S]*?)(?:<\/prompt>|<images>|<fabric>|$)/i.exec(text)?.[1]?.trim()
  const prompt = tagged ?? (/<analysis>/i.test(text) ? '' : text.trim())
  const imagesText = /<images>([\s\S]*?)(?:<\/images>|<fabric>|$)/i.exec(text)?.[1] ?? ''
  const useImages = [...new Set((imagesText.match(/\d+/g) ?? []).map(Number).filter(n => n >= 1 && n <= 32))]
  const fabricText = /<fabric>([\s\S]*?)(?:<\/fabric>|$)/i.exec(text)?.[1]
  const fabricNumber = Number(fabricText?.match(/\d+/)?.[0] ?? 0)
  const fabricImage = fabricText === undefined ? undefined : fabricNumber >= 1 && fabricNumber <= 32 ? fabricNumber : null
  // صورة القماش تُرسل للرسّام دائمًا حتى لو نسيها الكاتب في قائمة الصور.
  if (fabricImage && useImages.length && !useImages.includes(fabricImage)) useImages.push(fabricImage)
  return prompt.length > 200 ? { prompt, analysis, useImages, fabricImage } : null
}

export interface LabelledImage { label: string; data: string }

/** الصور بالترتيب الذي يُرسل به لكاتب الوصف ولنموذج الصور (Image 1، Image 2، …). */
export function labelledImages(input: DressImageInput): LabelledImage[] {
  return [
    ...input.designImages.map(image => ({ label: image.view === 'front' ? 'FRONT design sketch' : 'BACK design sketch', data: image.data })),
    ...(input.fabricImage ? [{ label: 'FABRIC photo', data: input.fabricImage }] : []),
    ...input.referenceImages.map(data => ({ label: 'REFERENCE dress photo', data })),
    ...(input.unclassifiedImages ?? []).map(data => ({ label: 'ORDER photo (unclassified)', data })),
  ]
}

/** نص مواد الطلب الذي يسبق الصور في رسالة كاتب الوصف (Sol عبر الـ API، أو Opus/Codex عبر الجسر). */
export function dressPromptMaterial(input: DressImageInput): string {
  return [
    input.notes ? `Staff extra notes for this image (highest priority):\n${input.notes}` : 'Staff extra notes: none.',
    `Agreed design notes (Arabic):\n${input.summary || '— none recorded —'}`,
    input.sourceSummary ? `Original recording transcript (raw speech-to-text):\n${input.sourceSummary}` : '',
    `Fabric field on the order: ${input.fabric || '—'}`,
    'The images below will be passed to the image model in this exact order:',
  ].filter(Boolean).join('\n\n')
}

// ---------------------------------------------------------------- تعديل صورة مولّدة

/** «تعديل بالذكاء الاصطناعي»: الصورة الحالية + طلب الموظفة (كتابة أو صوت) + صور مساعدة اختيارية. */
export const MAX_EDIT_HELPER_IMAGES = 3
const MAX_EDIT_INSTRUCTION = 4_000
export type DressEditScope = 'both' | 'front' | 'back'

export interface DressEditInput {
  kind: 'edit'
  /** الصورة المراد تعديلها (عرضية: الخلف يسارًا والأمام يمينًا). */
  image: string
  helperImages: string[]
  instruction: string
  scope: DressEditScope
  fabric: string
}

export function parseDressEditInput(body: unknown): DressEditInput | null {
  if (!body || typeof body !== 'object') return null
  const input = body as Record<string, unknown>
  if (input.kind !== 'edit' || !isInlineImage(input.image)) return null
  const helpers = input.helperImages ?? []
  if (!Array.isArray(helpers) || helpers.length > MAX_EDIT_HELPER_IMAGES || !helpers.every(isInlineImage)) return null
  const instruction = optionalText(input.instruction, MAX_EDIT_INSTRUCTION)
  const fabric = optionalText(input.fabric, MAX_FABRIC)
  if (!instruction || instruction.length < 2 || fabric === null) return null
  const scope: DressEditScope = input.scope === 'front' || input.scope === 'back' ? input.scope : 'both'
  return { kind: 'edit', image: input.image, helperImages: helpers, instruction, scope, fabric }
}

export const isDressEditInput = (input: unknown): input is DressEditInput =>
  !!input && typeof input === 'object' && (input as { kind?: unknown }).kind === 'edit'

/** تُنسخ في كل برومبت تعديل، ويكرّرها الجسر لمحرّكات الرسم: تعديل وليس تصميمًا جديدًا. */
export const DRESS_EDIT_STRICT_RULES = 'This is an EDIT of Image 1, not a new design. Return Image 1 unchanged except for the listed changes: the same two headless, armless ivory dress forms in the same places (LEFT form = BACK view, RIGHT form = FRONT view), the same scale, framing, background and lighting, and on the dress the same fabrics, colours, motif and its scale, beadwork placement, silhouette, length, hem and details. Make every listed change fully and clearly visible. Do not add a train, slit, ruffle, bow, belt, flower, cape, drape, extra layer, beadwork or any other detail that is not listed, and do not redraw or restyle the parts that are not listed. Landscape 3:2, photorealistic, no people, no text, no labels.'

export const DRESS_EDIT_INSTRUCTIONS = `You are the technical art director between a ladies' couture tailoring atelier in Saudi Arabia (Yasmin Al-Sham) and an image-editing model. Image 1 is the atelier's current photorealistic image of a client's dress: the same dress shown twice on two headless ivory dress forms standing side by side — the RIGHT form shows the FRONT, the LEFT form shows the BACK. The staff asked for changes to it in Arabic, typed or spoken (spoken requests come through speech-to-text and may contain recognition errors). The edited image is shown to the client and handed to the tailors, who sew exactly what they see, so anything the editing model changes without being asked becomes a real tailoring mistake.

Your job: turn the staff request into a precise, complete EDIT instruction that changes exactly what was asked and nothing else.

RULES
1. The staff request is law. Apply every change it asks for, fully and clearly visible: never soften, shrink, partly apply or skip one. Never add a change nobody asked for, and never "improve" anything.
2. Read the whole phrase. «لا», «بدون», «شيلي», «احذفي», «ما أبي», «بلاش» remove or forbid; «زيدي», «أضيفي», «حطي», «خلّيه» add or set; «أطول / أوسع / أكبر / أقصر ما يكون» is a superlative («as long / wide / big / short as possible»), not a negation. Read misspelt or misrecognised words for their meaning, using the glossary.
3. Study Image 1 first and name each part by where it is in the image (e.g. "the sleeves on both forms", "the neckline of the RIGHT (front) form", "the skirt of the LEFT (back) form"), so the editing model knows exactly where to edit. Describe each changed part as it must look AFTER the change (shape, length, width, volume, fabric, colour, position), not only the verb.
4. VIEWS: follow «Views to change» in the request. When it is both views, a change to something that goes all around the dress (its length, fabric, colour, skirt shape or volume, tiers, a band along the hem, the sleeves, the waist) is made on BOTH forms so they still show the same dress; a change to something seen from one side only (front neckline, back neckline, a back opening, a front slit, a back bow) is made on that form only. When it is one view only, the other form must stay exactly as in Image 1.
5. Everything the request does not change stays EXACTLY as in Image 1: the two dress forms, their positions, scale, framing, background and lighting, and on the dress every fabric, colour, motif and motif scale, beadwork placement, silhouette, length and hem, neckline, sleeves and detail. List them concretely in KEEP UNCHANGED.
6. A train exists only if the request asks for «ذيل» or Image 1 already has one. Unless the request asks for it, never add a train, a sweep or fabric pooling on the floor, a slit, ruffle, bow, belt, flower, cape, drape, extra layer or extra beadwork.
7. A new or changed part made of a fabric that is already on the dress (e.g. «نفس قماش التنورة», «من الشك») copies that fabric from its place in Image 1 at the same motif scale and colour. A fabric or colour the request names that is not on the dress is described plainly from the words; the fabric field on the order tells you the names of the order's fabrics.
8. HELPER photos (Image 2, …) are used only for what the request takes from them (e.g. «مثل الصورة» for the sleeve). Never copy their person, face, pose, background, colours, fabric or any other feature the request does not ask for.
9. If the request is unclear, choose the reading that changes the least while still clearly doing what was asked, and say so in the ANALYSIS.

YOUR REPLY has two parts.
ANALYSIS (working notes, English, for the atelier's records): the request transcribed and translated; each change with the part and the view(s) it applies to; anything ambiguous and how you read it.
PROMPT (for the image-editing model; English, plain text, no markdown), in these sections and in this order:
1. TASK, copied exactly: ${DRESS_EDIT_STRICT_RULES}
2. CHANGES: a numbered list; each line says which form(s) (RIGHT = FRONT, LEFT = BACK), which part, and exactly how it looks after the change.
3. KEEP UNCHANGED: every visible property of the dress the request does not change, concretely, part by part (fabric and motif, colours, silhouette, length and hem, neckline front and back, sleeves, train or none, embellishment placement).
4. IMAGES: Image 1 is the photo to edit; for each helper image, exactly what to take and what to ignore.
5. DO NOT: short lines for the likely mistakes for this edit (redrawing the whole dress, changing the fabric or its motif scale, changing the other view, moving the forms, adding a train …).
Up to about 500 words.

Glossary (Gulf/Levantine tailoring Arabic as used at reception):
${GLOSSARY.map(entry => '- ' + entry).join('\n')}`

/** صيغة رد التعديل للجسر (تحليل ثم برومبت)؛ Sol يرد بحقلي JSON بالمعنى نفسه. */
export const DRESS_EDIT_TAG_FORMAT = `Reply in exactly this format and nothing else:
<analysis>
…ANALYSIS…
</analysis>
<prompt>
…PROMPT…
</prompt>`

const EDIT_SCOPE_TEXT: Record<DressEditScope, string> = {
  both: 'both views, wherever each change belongs (see rule 4)',
  front: 'the FRONT view only (the RIGHT form); the BACK view (the LEFT form) must stay exactly as in Image 1',
  back: 'the BACK view only (the LEFT form); the FRONT view (the RIGHT form) must stay exactly as in Image 1',
}

export function editLabelledImages(input: DressEditInput): LabelledImage[] {
  return [
    { label: 'DRESS IMAGE TO EDIT (LEFT = BACK, RIGHT = FRONT)', data: input.image },
    ...input.helperImages.map(data => ({ label: 'HELPER photo', data })),
  ]
}

export function dressEditMaterial(input: DressEditInput): string {
  return [
    `Staff edit request (Arabic):\n${input.instruction}`,
    `Views to change: ${EDIT_SCOPE_TEXT[input.scope]}.`,
    `Fabric field on the order: ${input.fabric || '—'}`,
    'The images below will be passed to the image-editing model in this exact order:',
  ].join('\n\n')
}

/** كل ما يحتاجه كاتب الوصف ومحرّك الرسم لمهمة (تصميم جديد أو تعديل)؛ يستخدمه الجسر أيضًا. */
export interface DressTask {
  kind: 'design' | 'edit'
  images: LabelledImage[]
  material: string
  instructions: string
  tagFormat: string
  strictRules: string
}

export function dressTask(input: DressImageInput | DressEditInput): DressTask {
  if (isDressEditInput(input)) {
    return {
      kind: 'edit', images: editLabelledImages(input), material: dressEditMaterial(input),
      instructions: DRESS_EDIT_INSTRUCTIONS, tagFormat: DRESS_EDIT_TAG_FORMAT, strictRules: DRESS_EDIT_STRICT_RULES,
    }
  }
  return {
    kind: 'design', images: labelledImages(input), material: dressPromptMaterial(input),
    instructions: DRESS_PROMPT_INSTRUCTIONS, tagFormat: DRESS_PROMPT_TAG_FORMAT, strictRules: DRESS_IMAGE_STRICT_RULES,
  }
}

export interface NumberedImage extends LabelledImage { number: number }

/**
 * الصور التي تُرسل لمحرّك الرسم: ما طلبه الكاتب (مهم في «التوليد السريع»: صور القياسات والمكرر لا تُرسل)،
 * والرسمات دائمًا. كل صورة تحتفظ برقمها الأصلي (Image N) لأن الوصف يشير إليها به. بلا اختيار: كل الصور.
 * المسار المدفوع والجسر يستخدمان الدالة نفسها.
 */
export function selectDrawImages(images: LabelledImage[], useImages: number[] | null | undefined): NumberedImage[] {
  const numbered = images.map((image, index) => ({ ...image, number: index + 1 }))
  const keep = new Set(useImages ?? [])
  if (!keep.size) return numbered
  const wanted = numbered.filter(image => keep.has(image.number) || /sketch/i.test(image.label))
  return wanted.length ? wanted : numbered
}

const TRAIN_LINE = /(?:^|\n)[ \t]*(?:[-•*]|\d+[.)])?[ \t]*Train[ \t]*:[ \t]*([^\n]*)/i

/** هل تطلب المواصفة ذيلًا؟ من سطر «Train:» فيها؛ وإن غاب السطر فمن نسخة القواعد التي نسخها الكاتب. */
export function dressPromptHasTrain(prompt: string): boolean {
  const value = TRAIN_LINE.exec(prompt)?.[1]?.trim()
  if (!value) return prompt.includes('THIS DRESS HAS A TRAIN')
  return !/^[«"'(\s]*(?:none|no\b|not\b|n\/a|without)/i.test(value)
}

/**
 * يضمن أن قواعد الرسم داخل البرومبت تطابق سطر «Train» (لو نسخ الكاتب النسخة الخطأ تُستبدل)،
 * ويعيد النسخة التي يكرّرها الجسر لمحرّكات الرسم. فحص نصّي فوري، بلا أي نداء إضافي للنماذج.
 */
export function finalizeDressPrompt(prompt: string): { prompt: string; strictRules: string; hasTrain: boolean } {
  const hasTrain = dressPromptHasTrain(prompt)
  const right = hasTrain ? DRESS_IMAGE_STRICT_RULES_TRAIN : DRESS_IMAGE_STRICT_RULES
  const wrong = hasTrain ? DRESS_IMAGE_STRICT_RULES : DRESS_IMAGE_STRICT_RULES_TRAIN
  return { prompt: prompt.includes(wrong) ? prompt.split(wrong).join(right) : prompt, strictRules: right, hasTrain }
}

/** القماش في الصورة تقريبي: لم تُحدَّد صورة قماش، والكاتب لم يجد صورة تُظهر قماش الطلب. */
export function fabricIsApproximate(input: DressImageInput | DressEditInput, fabricImage: number | null | undefined): boolean {
  if (isDressEditInput(input) || input.fabricImage) return false
  if (fabricImage === undefined) return input.referenceImages.length + (input.unclassifiedImages?.length ?? 0) === 0
  return fabricImage === null
}

async function openRouter(path: string, apiKey: string, body: unknown, signal?: AbortSignal) {
  const response = await fetch(`${OPENROUTER}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'X-Title': 'Yasmin Al-Sham dress image' },
    body: JSON.stringify(body),
    signal,
  })
  const raw = await response.text()
  if (!response.ok) {
    console.error(`dress-image: OpenRouter ${path} ${response.status}`, raw.slice(0, 300))
    if (response.status === 402) throw new DressImageError('رصيد خدمة الذكاء الاصطناعي غير كافٍ؛ يرجى شحن الرصيد', 503)
    if (response.status === 400 && /moderation|safety|policy/i.test(raw)) throw new DressImageError('رفض نموذج الصور هذا الطلب؛ جرّبي صورًا مرجعية أخرى', 422)
    throw new DressImageError('تعذّر الاتصال بخدمة الذكاء الاصطناعي؛ أعيدي المحاولة', 502)
  }
  try { return JSON.parse(raw) } catch { throw new DressImageError('ردّ غير صالح من خدمة الذكاء الاصطناعي', 502) }
}

export interface DressPrompt {
  prompt: string
  analysis: string
  /** أرقام الصور التي يحتاجها نموذج الرسم (فارغة = كلها). */
  useImages: number[]
  /** لا توجد صورة قماش: القماش في الصورة تقريبي. */
  approxFabric: boolean
}

/** Sol يكتب برومبت الصورة (ومعه تحليله) من نص الطلب وصوره — لتصميم جديد أو لتعديل صورة. */
export async function writeDressPrompt(input: DressImageInput | DressEditInput, apiKey: string, signal?: AbortSignal): Promise<DressPrompt> {
  const task = dressTask(input)
  const design = task.kind === 'design'
  // التصميم الجديد: الكاتب يحدد أيضًا الصور التي تُرسل للرسّام وصورة القماش (كما يفعل Opus عبر الجسر بالوسمين images وfabric).
  const fields = design
    ? 'Return these JSON fields: "analysis" and "prompt" (the two parts); "images": the numbers of the images the image model must receive — always the sketches, plus every photo the PROMPT tells it to take something from; leave out photos that are not useful; and "fabric_image": the number of the image you used as the order\'s FABRIC photo (the material source), or 0 when no image shows the order\'s fabric.'
    : 'Return the two parts as the JSON fields "analysis" and "prompt".'
  const text = { type: 'string' }
  const content: unknown[] = [{ type: 'text', text: task.material }]
  task.images.forEach((image, i) => {
    content.push({ type: 'text', text: `Image ${i + 1} — ${image.label}:` })
    content.push({ type: 'image_url', image_url: { url: image.data, detail: 'high' } })
  })
  const data = await openRouter('/chat/completions', apiKey, {
    model: DRESS_PROMPT_MODEL,
    // التعديل أبسط من قراءة رسمة كاملة: تفكير أقل = أسرع.
    reasoning: { effort: task.kind === 'edit' ? 'low' : 'medium' },
    // بلا سقف يحجز OpenRouter كلفة أقصى مخرجات ممكنة فيرفض الطلب حين يقلّ الرصيد.
    max_tokens: task.kind === 'edit' ? 8000 : 12000,
    messages: [
      { role: 'system', content: `${task.instructions}\n\n${fields}` },
      { role: 'user', content },
    ],
    response_format: { type: 'json_schema', json_schema: { name: 'dress_image_prompt', strict: true, schema: {
      type: 'object', additionalProperties: false,
      required: design ? ['analysis', 'prompt', 'images', 'fabric_image'] : ['analysis', 'prompt'],
      properties: design
        ? { analysis: text, prompt: text, images: { type: 'array', items: { type: 'integer' } }, fabric_image: { type: 'integer' } }
        : { analysis: text, prompt: text },
    } } },
  }, signal)
  try {
    const parsed = JSON.parse(data.choices?.[0]?.message?.content ?? '')
    if (typeof parsed.prompt === 'string' && parsed.prompt.trim().length > 200) {
      const analysis = typeof parsed.analysis === 'string' ? parsed.analysis.trim() : ''
      if (!design) return { prompt: parsed.prompt.trim(), analysis, useImages: [], approxFabric: false }
      const useImages: number[] = Array.isArray(parsed.images)
        ? [...new Set<number>(parsed.images.filter((n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= 32))]
        : []
      const fabricImage: number | null | undefined = Number.isInteger(parsed.fabric_image) ? (parsed.fabric_image >= 1 ? parsed.fabric_image : null) : undefined
      if (fabricImage && useImages.length && !useImages.includes(fabricImage)) useImages.push(fabricImage)
      // قواعد الرسم داخل البرومبت تتبع سطر «Train» (بلا ذيل / ذيل مطلوب).
      return { prompt: finalizeDressPrompt(parsed.prompt.trim()).prompt, analysis, useImages, approxFabric: fabricIsApproximate(input, fabricImage) }
    }
  } catch { /* يقع أدناه */ }
  throw new DressImageError('تعذّر تجهيز وصف الفستان؛ أعيدي المحاولة', 502)
}

/**
 * يرسم الفستان بالبرومبت، ويعيد JPEG. useImages: الصور التي طلبها الكاتب فقط (الرسمات دائمًا)، كما يفعل الجسر —
 * صور القياسات والمكرر والمراجع غير المفيدة في «التوليد السريع» لا تصل إلى نموذج الرسم.
 */
export async function renderDressImage(prompt: string, input: DressImageInput | DressEditInput, apiKey: string, signal?: AbortSignal, useImages: number[] = []): Promise<Uint8Array> {
  const images = selectDrawImages(dressTask(input).images, useImages)
  // إن أُسقطت صور تتغير مواقعها؛ سطر تعريف يربط كل مرجع برقمه في الوصف (Image N).
  const renumbered = images.some((image, index) => image.number !== index + 1)
  const legend = images.map((image, index) => `reference ${index + 1} = Image ${image.number} (${image.label})`).join('; ')
  const data = await openRouter('/images', apiKey, {
    model: DRESS_IMAGE_MODEL,
    prompt: renumbered ? `Reference images, in order: ${legend}.\n\n${prompt}` : prompt,
    input_references: images.map(image => ({ type: 'image_url', image_url: { url: image.data } })),
    aspect_ratio: '3:2',
    quality: 'high',
    output_format: 'jpeg',
    output_compression: 92,
    n: 1,
  }, signal)
  const b64 = data?.data?.[0]?.b64_json
  if (typeof b64 !== 'string' || b64.length < 1000) throw new DressImageError('لم يُرجع نموذج الصور صورة؛ أعيدي المحاولة', 502)
  return Uint8Array.from(Buffer.from(b64, 'base64'))
}

export async function generateDressImage(input: DressImageInput | DressEditInput, apiKey: string, signal?: AbortSignal): Promise<{ image: Uint8Array } & DressPrompt> {
  const written = await writeDressPrompt(input, apiKey, signal)
  return { image: await renderDressImage(written.prompt, input, apiKey, signal, written.useImages), ...written }
}
