// Original layered anime character (bust). Every movable layer has a data-part name that the rig animates.
// Colours come from CSS variables so presets can be swapped without touching the drawing.
import type { Palette } from "./characters";

const v = (k: keyof Palette) => `var(--c-${k})`;

function Eye({ side }: { side: "L" | "R" }) {
  const x = side === "L" ? 166 : 234;
  const flip = side === "R" ? " scale(-1 1)" : "";
  return (
    <g transform={`translate(${x} 238)${flip}`}>
      <g data-part={`eye${side}`}>
        <path d="M-24 -4 C-16 -20 16 -22 24 -8 C25 9 13 20 0 20 C-14 20 -24 10 -24 -4 Z" fill="#fff" />
        <g clipPath={`url(#sclera${side})`}>
          <g data-part={`iris${side}`}>
            <ellipse cx="1" cy="3" rx="15" ry="19" fill="url(#irisGrad)" />
            <ellipse cx="1" cy="3" rx="15" ry="19" fill="none" stroke={v("irisTop")} strokeWidth="1.6" />
            <ellipse cx="1" cy="5" rx="6.5" ry="9" fill={v("irisTop")} />
            <ellipse cx="1" cy="13" rx="9" ry="4.5" fill={v("irisBottom")} opacity=".55" />
            <circle cx={side === "L" ? 7 : -5} cy="-6" r="5.6" fill="#fff" />
            <circle cx={side === "L" ? -5 : 7} cy="10" r="2.4" fill="#fff" opacity=".9" />
          </g>
          <path d="M-26 -12 C-14 -18 14 -20 26 -12 L26 -4 C14 -12 -14 -10 -26 -4 Z" fill={v("lash")} opacity=".18" />
        </g>
        <path d="M-27 -2 C-20 -20 14 -26 27 -9" stroke={v("lash")} strokeWidth="5" fill="none" strokeLinecap="round" />
        <path d="M-27 -2 L-33 -7" stroke={v("lash")} strokeWidth="3" strokeLinecap="round" />
        <path d="M-18 17 C-8 22 8 21 16 15" stroke={v("lash")} strokeWidth="1.4" fill="none" opacity=".45" strokeLinecap="round" />
      </g>
      <path data-part={`eyeClosed${side}`} d="M-25 2 C-12 10 12 10 25 2" stroke={v("lash")} strokeWidth="4.5" fill="none" strokeLinecap="round" opacity="0" />
      <path data-part={`eyeHappy${side}`} d="M-24 6 C-12 -10 12 -10 24 6" stroke={v("lash")} strokeWidth="4.5" fill="none" strokeLinecap="round" opacity="0" />
    </g>
  );
}

export function AnimeSvg({ palette }: { palette: Palette }) {
  const vars = Object.fromEntries(Object.entries(palette).map(([k, val]) => [`--c-${k}`, val])) as React.CSSProperties;
  return (
    <svg viewBox="0 0 400 520" className="block h-full w-full overflow-visible" style={vars} aria-label="Lumi, your study companion">
      <defs>
        <linearGradient id="irisGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={v("irisTop")} />
          <stop offset=".55" stopColor={v("irisMid")} />
          <stop offset="1" stopColor={v("irisBottom")} />
        </linearGradient>
        <linearGradient id="faceShade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={v("skinShade")} />
          <stop offset=".32" stopColor={v("skin")} />
        </linearGradient>
        <linearGradient id="hairGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={v("hair")} />
          <stop offset="1" stopColor={v("hairShade")} />
        </linearGradient>
        <clipPath id="scleraL">
          <path d="M-24 -4 C-16 -20 16 -22 24 -8 C25 9 13 20 0 20 C-14 20 -24 10 -24 -4 Z" />
        </clipPath>
        <clipPath id="scleraR">
          <path d="M-24 -4 C-16 -20 16 -22 24 -8 C25 9 13 20 0 20 C-14 20 -24 10 -24 -4 Z" />
        </clipPath>
      </defs>

      <g data-part="all">
        {/* long back hair */}
        <g data-part="hairBack">
          <path
            d="M200 92 C120 92 94 150 98 212 C102 272 90 332 80 402 C72 444 98 472 122 452 C136 440 138 402 142 362 L258 362 C262 402 264 440 278 452 C302 472 332 444 324 402 C310 332 298 272 302 212 C306 150 280 92 200 92 Z"
            fill="url(#hairGrad)"
          />
          <path d="M138 250 L262 250 L264 364 L136 364 Z" fill={v("hairShade")} />
        </g>

        {/* body */}
        <g data-part="body">
          <path d="M70 500 C70 440 104 394 160 374 L182 354 L218 354 L240 374 C296 394 330 440 330 500 C300 514 100 514 70 500 Z" fill={v("outfit")} />
          <path d="M150 380 C170 400 230 400 250 380 L246 420 C226 432 174 432 154 420 Z" fill={v("skinShade")} opacity=".25" />
          <path d="M184 296 L216 296 L218 358 C210 364 190 364 182 358 Z" fill={v("skin")} />
          <path d="M184 298 C192 314 208 314 216 298 L216 318 C208 326 192 326 184 318 Z" fill={v("skinShade")} />
          <path
            d="M160 374 L182 354 L200 412 L218 354 L240 374 C262 382 284 394 298 406 L232 442 L200 420 L168 442 L102 406 C116 394 138 382 160 374 Z"
            fill={v("collar")}
          />
          <path d="M108 408 L168 436 M292 408 L232 436" stroke="#fff" strokeWidth="3" opacity=".9" />
          <g data-part="ribbon">
            <path d="M200 424 L170 410 L175 442 Z" fill={v("ribbon")} />
            <path d="M200 424 L230 410 L225 442 Z" fill={v("ribbon")} />
            <path d="M196 428 L186 466 L200 456 L214 466 L204 428 Z" fill={v("ribbon")} opacity=".92" />
            <circle cx="200" cy="425" r="6.5" fill={v("ribbon")} />
            <circle cx="198" cy="423" r="2" fill="#fff" opacity=".5" />
          </g>
        </g>

        {/* head */}
        <g data-part="head">
          <ellipse cx="129" cy="232" rx="9" ry="14" fill={v("skinShade")} />
          <ellipse cx="271" cy="232" rx="9" ry="14" fill={v("skinShade")} />
          <path
            d="M128 198 C128 142 160 112 200 112 C240 112 272 142 272 198 C272 234 266 264 246 284 C232 298 214 308 200 310 C186 308 168 298 154 284 C134 264 128 234 128 198 Z"
            fill="url(#faceShade)"
          />

          <g data-part="features">
            <g data-part="blush">
              <ellipse cx="154" cy="266" rx="16" ry="7" fill="#ff8fab" opacity=".4" />
              <ellipse cx="246" cy="266" rx="16" ry="7" fill="#ff8fab" opacity=".4" />
              <path d="M146 262 l-4 8 M154 262 l-4 8 M162 262 l-4 8 M240 262 l-4 8 M248 262 l-4 8 M256 262 l-4 8" stroke="#ff6f91" strokeWidth="1.5" opacity=".45" strokeLinecap="round" />
            </g>
            <Eye side="L" />
            <Eye side="R" />
            <path data-part="browL" d="M144 202 C156 195 174 195 186 200" stroke={v("hairShade")} strokeWidth="3.6" fill="none" strokeLinecap="round" />
            <path data-part="browR" d="M214 200 C226 195 244 195 256 202" stroke={v("hairShade")} strokeWidth="3.6" fill="none" strokeLinecap="round" />
            <path data-part="nose" d="M200 262 C199 267 200 270 203 270" stroke={v("skinShade")} strokeWidth="2" fill="none" strokeLinecap="round" />
            <g data-part="mouthGroup">
              <path data-part="mouth" d="M191 286 Q200 292 209 286" stroke="#b8405e" strokeWidth="2.6" fill="#a8324f" strokeLinecap="round" strokeLinejoin="round" />
              <ellipse data-part="tongue" cx="200" cy="292" rx="5" ry="0" fill="#ff8fa3" />
            </g>
          </g>

          {/* front hair */}
          <g data-part="hairFront">
            <path data-part="crown" d="M124 208 C112 122 168 86 210 90 C262 94 292 142 278 212 C270 178 250 152 226 144 C190 134 150 148 134 178 Z" fill={v("hair")} />
            <g data-part="lockL">
              <path d="M140 172 C120 214 116 274 124 334 C128 352 140 356 142 340 C140 292 146 242 158 202 Z" fill={v("hair")} />
              <path d="M136 200 C128 240 126 290 130 326" stroke={v("hairLight")} strokeWidth="2" fill="none" opacity=".5" />
            </g>
            <g data-part="lockR">
              <path d="M260 172 C280 214 284 274 276 334 C272 352 260 356 258 340 C260 292 254 242 242 202 Z" fill={v("hair")} />
              <path d="M264 200 C272 240 274 290 270 326" stroke={v("hairLight")} strokeWidth="2" fill="none" opacity=".5" />
            </g>
            <g data-part="bangs">
            <path
              d="M132 182 C146 142 198 128 236 140 C260 148 274 172 278 204 L268 216 C264 198 258 188 252 184 L250 218 C242 194 234 182 228 178 L224 226 C216 198 208 184 200 178 L192 220 C188 198 180 186 170 182 L164 216 C160 198 154 190 148 188 L138 212 C134 202 132 192 132 182 Z"
              fill={v("hair")}
            />
            <path d="M150 156 C172 138 218 134 246 150 C222 146 178 148 156 166 Z" fill={v("hairLight")} opacity=".75" />
            <path d="M214 140 C220 150 222 160 222 172" stroke={v("hairShade")} strokeWidth="2" opacity=".35" fill="none" />
            <path d="M176 146 C172 158 170 168 170 180" stroke={v("hairShade")} strokeWidth="2" opacity=".35" fill="none" />
            <path d="M252 140 l4 9 10 1 -8 6 3 10 -9 -6 -9 6 3 -10 -8 -6 10 -1 Z" fill={v("clip")} />
            </g>
            <g data-part="ahoge">
              <path d="M206 94 C200 70 214 54 234 58 C218 64 212 76 214 94 Z" fill={v("hair")} />
            </g>
          </g>

          {/* cat-ear headphones */}
          <g data-part="phones">
            <path d="M146 130 L134 90 L172 112 Z" fill={v("phones")} />
            <path d="M148 123 L141 101 L162 114 Z" fill="#ff9ec0" />
            <path d="M254 130 L266 90 L228 112 Z" fill={v("phones")} />
            <path d="M252 123 L259 101 L238 114 Z" fill="#ff9ec0" />
            <path d="M118 218 C110 118 290 118 282 218" stroke={v("phones")} strokeWidth="10" fill="none" strokeLinecap="round" />
            <rect x="104" y="198" width="30" height="58" rx="13" fill={v("phonesAccent")} />
            <rect x="266" y="198" width="30" height="58" rx="13" fill={v("phonesAccent")} />
            <rect x="110" y="206" width="12" height="42" rx="6" fill="#fff" opacity=".25" />
            <circle data-part="ledGlow" cx="119" cy="242" r="7" fill="#3dd6d0" opacity="0" />
            <circle data-part="led" cx="119" cy="242" r="3" fill="#3dd6d0" opacity=".25" />
          </g>
        </g>

        {/* anime "manpu" effects */}
        <g data-part="fxSparkle" opacity="0">
          <path d="M318 120 l5 13 13 5 -13 5 -5 13 -5 -13 -13 -5 13 -5 Z" fill="#ffd36e" />
          <path d="M296 92 l3 7 7 3 -7 3 -3 7 -3 -7 -7 -3 7 -3 Z" fill="#ff9ec0" />
          <path d="M84 132 l3 8 8 3 -8 3 -3 8 -3 -8 -8 -3 8 -3 Z" fill="#a6f1ff" />
        </g>
        <g data-part="fxThink" opacity="0">
          <circle cx="292" cy="110" r="5" fill="#fff" opacity=".9" />
          <circle cx="308" cy="94" r="7" fill="#fff" opacity=".9" />
          <circle cx="328" cy="74" r="9" fill="#fff" opacity=".9" />
        </g>
        <g data-part="fxQuestion" opacity="0">
          <text x="300" y="118" fontSize="44" fontWeight="800" fill="#ffd36e" stroke="#2a2045" strokeWidth="2" fontFamily="Segoe UI, sans-serif">?</text>
          <path d="M272 168 C268 176 268 182 272 184 C276 182 276 176 272 168 Z" fill="#a6e3ff" stroke="#6ab7e8" strokeWidth="1.2" />
        </g>
        <g data-part="fxBang" opacity="0">
          <text x="300" y="118" fontSize="46" fontWeight="900" fill="#ff6f91" stroke="#2a2045" strokeWidth="2" fontFamily="Segoe UI, sans-serif">!</text>
        </g>
      </g>
    </svg>
  );
}
