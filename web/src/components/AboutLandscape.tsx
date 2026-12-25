import { useId } from "react";
import "./AboutLandscape.css";

// Reuse the same stand of pines at different scales along the three shorelines.
const AboutLandscape = () => {
  const pine = useId();
  const grove = useId();

  return (
    <div aria-hidden="true" className="about-landscape pointer-events-none absolute inset-0 -z-10 select-none">
      <svg className="absolute end-0 bottom-0 w-full rtl:-scale-x-100" viewBox="0 0 704 192" fill="currentColor">
        <defs>
          <path
            id={pine}
            d="M0 0 2 16 1 15 4 26 2 25 5 35 3 34 7 46 4 45 8 56 4 54 10 67 6 65 11 78 6 75 13 89 2 86 1 100H-1L-2 87-12 90-6 76-11 78-5 64-10 67-4 53-8 56-4 44-7 47-3 34-5 36-2 24-4 26-1 15-2 16Z"
          />
          <g id={grove}>
            <use href={`#${pine}`} transform="translate(0 -14) scale(.14)" />
            <use href={`#${pine}`} transform="translate(3 -9) scale(.09)" />
            <use href={`#${pine}`} transform="translate(5 -18) scale(.18)" />
            <use href={`#${pine}`} transform="translate(8 -12) scale(.12)" />
            <use href={`#${pine}`} transform="translate(11 -20) scale(.20)" />
            <use href={`#${pine}`} transform="translate(15 -16) scale(.16)" />
            <use href={`#${pine}`} transform="translate(18 -12) scale(.12)" />
          </g>
        </defs>
        <circle cx="535" cy="77" r="23" fill="var(--sun)" />
        <path
          d="M120 144L165 109 218 109 250 115 266 118 293 103 326 104 340 96 352 97 365 91 382 88 402 94 430 79 446 84 461 81 474 89 490 92 497 99 514 106 538 112 554 104 565 104 590 92 626 96 670 78 710 68V145Z"
          opacity=".13"
        />
        <path
          d="M130 143L183 118 235 117 265 109 301 113 335 98 356 98 397 103 417 96 441 105 463 108 477 115 492 117 513 128 542 136 563 138 565 143Z"
          opacity=".18"
        />
        <path
          d="M430 145L472 140 479 137 499 135 512 130 538 126 564 116 577 116 609 97 621 93 637 83 646 82 666 70 685 68 710 55V145Z"
          opacity=".23"
        />
        <path d="M511 148L535 140 557 139 565 134 577 132 600 128 627 117 639 116 659 107 669 105 691 94 710 92V148Z" opacity=".35" />
        <path d="M0 143H704V192H0Z" fill="var(--sky)" />
        <path d="M0 143H704V192H0Z" opacity=".13" />
        <path
          d="M290 158h39m8 1h26m-56 9h32m-4 4h23m9-14h15m-19 5h17m5-3h8m10-3h33m5 4h12m-42 5h25m9 6h19m-85 3h23m-8 7h25m-13 3h9m26-5h12m-6 4h36m-11-7h17m-10-9h21m-6-7h11m-30-12h19m14 2h13m-20 6h8m-1 14h12m-22 14h17m2-6h14m-10 9h30m16-5h12m-13-9h25m7-9h31m-48-11h17m-22-6h21m-6 8h8m15-1h15m-25 6h18m-28 9h12m15 2h11m-98-26h13m4 16h6m-212 22h16m28-8h17"
          stroke="currentColor"
          strokeWidth=".7"
          opacity=".27"
        />
        <path
          d="M528 145h15m-14 2h9m-5 3h14m-21 3h13m-7 2h15m-23 4h14m-13 2h9m6 3h8m-18 2h14m-27 3h15m5 3h11m-26 2h18m-9 4h12m-24 3h8m6 4h16m-35 3h15"
          stroke="var(--reflection)"
          strokeWidth="1.4"
        />
        <g opacity=".43">
          <path d="M125 115Q225 89 335 121Q428 138 477 144L502 146 420 148 120 147Z" />
          <g transform="translate(295 118) skewY(9)">
            {[1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2].map((scale, i) => (
              <use key={scale} href={`#${grove}`} transform={`translate(${i * 19} 0) scale(1 ${scale})`} />
            ))}
          </g>
        </g>
        <g opacity=".64">
          <path d="M550 150L582 141 600 136 638 126 683 114 710 110V154L646 155 605 151Z" />
          <g transform="translate(579 143) skewY(-14)">
            {[0.15, 0.4, 0.7, 0.65, 1.1, 0.9, 1.4].map((scale, i) => (
              <use key={scale} href={`#${grove}`} transform={`translate(${i * 19} 0) scale(1 ${scale})`} />
            ))}
          </g>
        </g>
        <path d="M586 158l36 -2 43 3 -15 1 -35 -1ZM476 154l-20 -2 -53 1 -59 5Z" opacity=".36" />
        <path d="M534 185l35 -3 6 -3 21 -3 13 -4 18 -3 20 -4 17 -3 16 -2 30 -5V194H515L559 191 575 188Z" />
        <use href={`#${grove}`} transform="translate(609 174) skewY(-10) scale(1.1 .75)" />
        <use href={`#${grove}`} transform="translate(628 171) skewY(-10) scale(1.7 1.8)" />
        <use href={`#${grove}`} transform="translate(652 166) skewY(-10) scale(2.3 2.8)" />
        <use href={`#${pine}`} transform="translate(656 109) scale(.55)" />
        <use href={`#${pine}`} transform="translate(676 79) scale(.85)" />
        <use href={`#${pine}`} transform="translate(685 95) scale(.66)" />
        <use href={`#${pine}`} transform="translate(702 61)" />
        <path d="M387 64h55m-38 -4h53m104 9h39m-49 4h32M500 86h34m-49 3h36" stroke="var(--sky)" strokeWidth="1.6" opacity=".84" />
        <path
          className="@max-[27rem]:hidden"
          d="M466 44q5 -1 8 3q1 -4 7 -6M485 35q4 0 6 3q2 -4 6 -4M445 40q3 -1 5 1q1 -3 4 -3"
          stroke="var(--flock)"
          strokeWidth="1.2"
          fill="none"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
};

export default AboutLandscape;
