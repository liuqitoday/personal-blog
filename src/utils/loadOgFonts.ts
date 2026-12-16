import { fontData, experimental_getFontFileURL } from "astro:assets";
import type { Font } from "satori";
import { getFontPathByWeight } from "@/utils/getFontPathByWeight";

type OgFontSpec = {
  cssVariable: keyof typeof fontData;
  name: string;
  weight: 400 | 700;
  lang?: string;
};

const OG_FONTS: OgFontSpec[] = [
  {
    cssVariable: "--font-google-sans-code",
    name: "Google Sans Code",
    weight: 400,
  },
  {
    cssVariable: "--font-google-sans-code",
    name: "Google Sans Code",
    weight: 700,
  },
  {
    cssVariable: "--font-noto-sans-sc",
    name: "Noto Sans SC",
    weight: 400,
    lang: "zh-CN",
  },
  {
    cssVariable: "--font-noto-sans-sc",
    name: "Noto Sans SC",
    weight: 700,
    lang: "zh-CN",
  },
];

export async function loadOgFonts(url: URL): Promise<Font[]> {
  return Promise.all(
    OG_FONTS.map(async spec => {
      const fonts = fontData[spec.cssVariable];
      const fontPath = getFontPathByWeight(fonts, spec.weight);

      if (fontPath === undefined) {
        throw new Error(
          `Cannot find the ${spec.name} ${spec.weight} font path.`
        );
      }

      const data = await fetch(experimental_getFontFileURL(fontPath, url)).then(
        res => res.arrayBuffer()
      );

      return {
        name: spec.name,
        data,
        weight: spec.weight,
        style: "normal",
        ...(spec.lang ? { lang: spec.lang } : {}),
      } satisfies Font;
    })
  );
}
