// The Siamsil mark: an S made of a navy and a gold ribbon. Colors come from CSS variables so one component works on light
// and dark surfaces (navy and gold on light; white and gold on the midnight dark theme). Decorative: the name is next to
// it as text. PREVIEW: traced from a flat image. Replace with the designer's vector before launch.
export function BrandMark({ size = 32, className }: { size?: number; className?: string }) {
  return (
    <svg className={`brand-mark${className ? ` ${className}` : ""}`} width={size} height={size} viewBox="112 121 780 780" aria-hidden="true" focusable="false">
      <path d="M514.2,140.5L849,326L718.6,401.1C642.5,368.6 577.9,345.9 510,324C441.4,301.6 409.3,283.3 408.2,256.3C416.9,223.2 433.5,208 514.2,140.5Z" fill="var(--mark-a, #132a54)" />
      <path d="M454.6,175.6L299.2,267.7C261.8,290.2 242.4,319.4 242,346C247.2,403.9 314.4,469.7 495.2,489.9C676.1,497 826.6,522.7 877.9,615.8C893.2,527.6 786.9,439.9 619.4,382.4C570.8,363.9 523.7,348.9 490.4,338.5C422.7,315.7 388.5,290.6 388.1,258.8C388.6,231.5 419.3,195.7 454.6,175.6Z" fill="var(--mark-a, #132a54)" />
      <path d="M507.7,881.2L178.3,707.7L297.3,633.3C358.2,665 438.2,683.7 478.6,698.8C602,730.7 614.5,757.6 611.4,775.5C615.1,787.1 577,840.7 507.7,881.2Z" fill="var(--mark-b, #d5a023)" />
      <path d="M583.1,840.4L707.2,772.6C762.4,745 772.6,722.7 779.8,697.7C774,619.7 666.2,566.7 507.1,553.3C306.1,538.6 201.5,511.2 125.5,426.9C124.2,511.5 200.7,580.1 356.4,637.9C412.6,656.9 517.3,691.5 534,693.2C605.1,721.6 635.8,738.8 632.6,780.6C639.1,763.9 625.5,813.7 583.1,840.4Z" fill="var(--mark-b, #d5a023)" />
    </svg>
  );
}
