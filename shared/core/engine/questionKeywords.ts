// Bounded Traditional Chinese keyword normalization, not a general-purpose converter.
// Use only for classification; retain the original question for storage and interpretation.
const pairs = '時时麼么幾几擇择該该哪哪風风遷迁尋寻丟丢見见選选決决絕绝辭辞職职值值愛爱戀恋復复歡欢結结對对曖暧親亲業业試试闆板創创學学項项錢钱財财運运資资賺赚債债還还買买體体術术療疗檢检關关團团領领導导貴贵慮虑長长靈灵狀状辦办緒绪這这個个會会嗎吗為为樣样沒没怎怎後后發发現现來来離离開开轉转場场員员屬属績绩門门與与實实經经過过續续應应換换難难壓压緊紧張张憂忧猶犹豫豫糾纠棄弃願愿夢梦謝谢順顺氣气厭厌煩烦傷伤淚泪讀读書书課课習习錄录證证師师國国簽签遠远鄉乡緣缘賦赋覺觉輪轮禪禅義义綜综認认識识預预測测類类趨趋勢势題题議议擔担懷怀醫医藥药減减檔档東东獲获處处解解險险夥伙劃划勞劳總总萬万兩两雙双間间環环們们媽妈兒儿輩辈閨闺誤误疏疏擾扰損损虧亏賠赔貸贷車车獎奖遺遗產产賭赌專专論论畢毕級级晉晋爾尔約约軌轨內内對对聯联絡络';

const keywordChars: Record<string, string> = {};
for (let i = 0; i < pairs.length; i += 2) keywordChars[pairs[i]] = pairs[i + 1];

export function normalizeQuestionKeywords(question: string): string {
  // Taiwanese terminology not covered by a character-for-character mapping.
  return Array.from(question.normalize('NFKC').toLowerCase()
    .replace(/複合/g, '复合').replace(/甚麼/g, '什么').replace(/什麼/g, '什么')
    .replace(/轉職/g, '跳槽').replace(/離職/g, '辞职').replace(/考試/g, '考试')
    .replace(/復健/g, '康复').replace(/身體/g, '身体').replace(/不見了/g, '不见了'))
    .map(ch => keywordChars[ch] || ch).join('');
}
