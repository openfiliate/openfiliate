import type { DocCallout } from "./docs-catalog.js";
import { normalizeLocale } from "./i18n.js";

/**
 * SDKs by docs page. Set `published` once the package can be installed from its registry: the note
 * below then leaves that page and names the SDK as available on the other pages, in every language.
 */
export const SDK_RELEASES = {
  "sdk-web": { name: "Web", published: false },
  "sdk-node": { name: "Node.js", published: false },
  "sdk-python": { name: "Python", published: false },
  "sdk-go": { name: "Go", published: true },
  "sdk-php": { name: "PHP", published: false },
  "sdk-ruby": { name: "Ruby", published: false },
  "sdk-java": { name: "Java", published: false },
  "sdk-dotnet": { name: ".NET", published: false },
  "sdk-rust": { name: "Rust", published: false },
  "sdk-swift": { name: "Swift", published: true },
  "sdk-kotlin": { name: "Kotlin", published: false },
  "sdk-react-native": { name: "React Native", published: false },
  "sdk-flutter": { name: "Flutter", published: true },
} as const satisfies Record<string, { name: string; published: boolean }>;

const releases: ReadonlyArray<{ name: string; published: boolean }> = Object.values(SDK_RELEASES);
const namesWhere = (published: boolean): string =>
  releases.filter((s) => s.published === published).map((s) => s.name).join(", ");

/** SDKs that can be installed today, and those still on their way ("" when there are none). */
export const PUBLISHED_SDK_NAMES = namesWhere(true);
export const UNPUBLISHED_SDK_NAMES = namesWhere(false);

const SOURCE = "[openfiliate/openfiliate](https://github.com/openfiliate/openfiliate)";

// Written here rather than in the docs translation files, so a release needs no new translations.
const TEXT: Record<string, { title: string; body: string }> = {
  en: {
    title: "Some SDK packages are not out yet",
    body: `Ready to install: ${PUBLISHED_SDK_NAMES}. Not published yet: ${UNPUBLISHED_SDK_NAMES}; their install commands don't work today. For those, use the script tag and the REST examples: [Start here](guide:quickstart), [API reference](guide:api-reference). The source of every SDK is on GitHub (${SOURCE}, under \`sdks/\`).`,
  },
  de: {
    title: "Einige SDK-Pakete sind noch nicht verfügbar",
    body: `Schon installierbar: ${PUBLISHED_SDK_NAMES}. Noch nicht veröffentlicht: ${UNPUBLISHED_SDK_NAMES}; ihre Installationsbefehle funktionieren derzeit nicht. Nutze dafür das Script-Tag und die REST-Beispiele: [Hier starten](guide:quickstart), [API-Referenz](guide:api-reference). Der Quellcode aller SDKs liegt auf GitHub (${SOURCE}, unter \`sdks/\`).`,
  },
  fr: {
    title: "Certains packages SDK ne sont pas encore disponibles",
    body: `Déjà installables : ${PUBLISHED_SDK_NAMES}. Pas encore publiés : ${UNPUBLISHED_SDK_NAMES} ; leurs commandes d'installation ne fonctionnent pas pour l'instant. Pour ceux-ci, utilisez la balise script et les exemples REST : [Commencer ici](guide:quickstart), [Référence de l'API](guide:api-reference). Le code source de tous les SDK est sur GitHub (${SOURCE}, dans \`sdks/\`).`,
  },
  es: {
    title: "Algunos paquetes de SDK aún no están disponibles",
    body: `Ya se pueden instalar: ${PUBLISHED_SDK_NAMES}. Aún sin publicar: ${UNPUBLISHED_SDK_NAMES}; sus comandos de instalación no funcionan por ahora. Para esos, usa la etiqueta de script y los ejemplos REST: [Empieza aquí](guide:quickstart), [Referencia de la API](guide:api-reference). El código fuente de todos los SDK está en GitHub (${SOURCE}, en \`sdks/\`).`,
  },
  "pt-BR": {
    title: "Alguns pacotes de SDK ainda não estão disponíveis",
    body: `Já podem ser instalados: ${PUBLISHED_SDK_NAMES}. Ainda não publicados: ${UNPUBLISHED_SDK_NAMES}; os comandos de instalação deles não funcionam por enquanto. Para esses, use a tag de script e os exemplos REST: [Comece aqui](guide:quickstart), [Referência da API](guide:api-reference). O código-fonte de todos os SDKs está no GitHub (${SOURCE}, em \`sdks/\`).`,
  },
  ja: {
    title: "一部の SDK パッケージはまだ公開されていません",
    body: `インストール可能：${PUBLISHED_SDK_NAMES}。未公開：${UNPUBLISHED_SDK_NAMES}（現時点ではインストールコマンドは動作しません）。未公開の SDK については、スクリプトタグと REST の例を使用してください：[はじめに](guide:quickstart)、[API リファレンス](guide:api-reference)。すべての SDK のソースコードは GitHub（${SOURCE} の \`sdks/\`）にあります。`,
  },
  ko: {
    title: "일부 SDK 패키지는 아직 배포되지 않았습니다",
    body: `지금 설치 가능: ${PUBLISHED_SDK_NAMES}. 아직 배포 전: ${UNPUBLISHED_SDK_NAMES}(현재 설치 명령이 작동하지 않습니다). 배포 전인 SDK는 스크립트 태그와 REST 예제를 사용하세요: [시작하기](guide:quickstart), [API 레퍼런스](guide:api-reference). 모든 SDK의 소스 코드는 GitHub(${SOURCE}의 \`sdks/\`)에 있습니다.`,
  },
  "zh-CN": {
    title: "部分 SDK 软件包尚未发布",
    body: `现在可以安装：${PUBLISHED_SDK_NAMES}。尚未发布：${UNPUBLISHED_SDK_NAMES}，它们的安装命令目前无法使用。对于这些 SDK，请使用脚本标签和 REST 示例：[从这里开始](guide:quickstart)、[API 参考](guide:api-reference)。所有 SDK 的源代码都在 GitHub 上（${SOURCE} 的 \`sdks/\` 目录）。`,
  },
  "zh-TW": {
    title: "部分 SDK 套件尚未發布",
    body: `現在可以安裝：${PUBLISHED_SDK_NAMES}。尚未發布：${UNPUBLISHED_SDK_NAMES}，它們的安裝指令目前無法使用。對於這些 SDK，請使用指令碼標籤與 REST 範例：[從這裡開始](guide:quickstart)、[API 參考](guide:api-reference)。所有 SDK 的原始碼都在 GitHub 上（${SOURCE} 的 \`sdks/\` 目錄）。`,
  },
  ar: {
    title: "بعض حِزم SDK لم تُنشر بعد",
    body: `متاحة للتثبيت الآن: ${PUBLISHED_SDK_NAMES}. لم تُنشر بعد: ${UNPUBLISHED_SDK_NAMES}، ولا تعمل أوامر تثبيتها حاليًا. استخدم لها وسم السكربت وأمثلة REST: [ابدأ من هنا](guide:quickstart)، [مرجع API](guide:api-reference). الشيفرة المصدرية لجميع حِزم SDK موجودة على GitHub ([openfiliate/openfiliate](https://github.com/openfiliate/openfiliate)، ضمن \`sdks/\`).`,
  },
};

const NOTE: DocCallout = { kind: "info", ...TEXT.en! };

/** The note for pages that show several SDKs; empty once every SDK is published. */
export const SDK_CALLOUTS: DocCallout[] = UNPUBLISHED_SDK_NAMES ? [NOTE] : [];

/** The note for one SDK's own page; empty once that SDK is published. */
export function sdkPageCallouts(guideId: string): DocCallout[] {
  return SDK_RELEASES[guideId as keyof typeof SDK_RELEASES]?.published ? [] : SDK_CALLOUTS;
}

export const isSdkCallout = (callout: DocCallout): boolean => callout === NOTE;

export function localizedSdkCallout(locale?: string | null): DocCallout {
  return { kind: "info", ...(TEXT[normalizeLocale(locale)] ?? TEXT.en!) };
}
