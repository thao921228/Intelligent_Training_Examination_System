import { useMemo } from 'react'

interface WatermarkProps {
  text: string
}

export default function Watermark({ text }: WatermarkProps) {
  const bg = useMemo(() => {
    const textEscaped = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='320' height='220'><g transform='translate(35,120) rotate(-24)'><text x='0' y='0' fill='rgba(17,24,39,0.12)' font-size='20' font-family='Arial, sans-serif'>${textEscaped}</text></g></svg>`
    return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`
  }, [text])

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[9999]"
      style={{ backgroundImage: bg, backgroundRepeat: 'repeat' }}
    />
  )
}
