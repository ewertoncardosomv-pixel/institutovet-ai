import { useRef, useState } from 'react';
import { fmtDay } from '../lib/format';

export interface Series {
  key: string;
  label: string;
  color: string;
  values: number[];
}

/**
 * Gráfico de linhas simples em SVG: um eixo, linhas de 2px, legenda + rótulo no fim da linha,
 * cruz de leitura com tooltip ao passar o mouse, e alternância para tabela.
 */
export function LineChart({ days, series, height = 240 }: { days: string[]; series: Series[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);

  const W = 760;
  const H = height;
  const pad = { top: 12, right: 78, bottom: 26, left: 34 };
  const iw = W - pad.left - pad.right;
  const ih = H - pad.top - pad.bottom;
  const maxRaw = Math.max(0, ...series.flatMap((s) => s.values));
  const step = niceStep(maxRaw);
  const yMax = Math.max(step * 4, Math.ceil(maxRaw / step) * step);
  const ticks = Array.from({ length: Math.round(yMax / step) + 1 }, (_, i) => i * step);
  const x = (i: number) => pad.left + (days.length <= 1 ? iw / 2 : (i / (days.length - 1)) * iw);
  const y = (v: number) => pad.top + ih - (v / yMax) * ih;
  // No máximo ~8 datas no eixo (sempre inclui o último dia), para não sobrepor em períodos longos.
  const labelEvery = Math.max(1, Math.ceil(days.length / 8));

  // Rótulos no fim das linhas, afastados para não colidirem.
  // Empilha para cima a partir do mais baixo, para não invadir a área das datas.
  const ends = series.map((s) => ({ s, y: y(s.values.at(-1) ?? 0) })).sort((a, b) => b.y - a.y);
  for (let i = 1; i < ends.length; i++) if (ends[i - 1]!.y - ends[i]!.y < 14) ends[i]!.y = ends[i - 1]!.y - 14;

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const rect = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.round(((px - pad.left) / iw) * (days.length - 1));
    setHover(Math.min(days.length - 1, Math.max(0, i)));
  };

  const total = series.reduce((acc, s) => acc + s.values.reduce((a, b) => a + b, 0), 0);

  return (
    <div>
      <div className="row" style={{ marginBottom: 4 }}>
        <div className="legend">
          {series.map((s) => (
            <span key={s.key}><span className="swatch" style={{ background: s.color }} />{s.label}</span>
          ))}
        </div>
        <div className="spacer" />
        <button className="small" onClick={() => setAsTable((v) => !v)}>{asTable ? 'Ver gráfico' : 'Ver tabela'}</button>
      </div>

      {asTable ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Dia</th>{series.map((s) => <th key={s.key} className="num">{s.label}</th>)}</tr></thead>
            <tbody>
              {days.map((d, i) => (
                <tr key={d}><td>{fmtDay(d)}</td>{series.map((s) => <td key={s.key} className="num">{s.values[i]}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart" ref={wrap}>
          {total === 0 && (
            <p className="muted small" style={{ position: 'absolute', top: '38%', width: '100%', textAlign: 'center' }}>
              Nenhuma chamada de IA nos últimos 14 dias.
            </p>
          )}
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Chamadas por IA nos últimos 14 dias">
            {ticks.map((t) => (
              <g key={t}>
                <line className={t === 0 ? 'baseline' : 'grid-line'} x1={pad.left} x2={pad.left + iw} y1={y(t)} y2={y(t)} />
                <text className="tick" x={pad.left - 8} y={y(t) + 4} textAnchor="end">{t}</text>
              </g>
            ))}
            {days.map((d, i) => ((days.length - 1 - i) % labelEvery === 0 ? (
              <text key={d} className="tick" x={x(i)} y={H - 6} textAnchor={i === days.length - 1 ? 'end' : 'middle'}>{fmtDay(d)}</text>
            ) : null))}
            {hover !== null && <line className="crosshair" x1={x(hover)} x2={x(hover)} y1={pad.top} y2={pad.top + ih} />}
            {series.map((s) => (
              <polyline key={s.key} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round"
                points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />
            ))}
            {hover !== null && series.map((s) => (
              <circle key={s.key} cx={x(hover)} cy={y(s.values[hover] ?? 0)} r={4.5} fill={s.color} stroke="var(--surface)" strokeWidth={2} />
            ))}
            {total > 0 && ends.map(({ s, y: ly }) => (
              <text key={s.key} x={pad.left + iw + 8} y={ly + 4} fontSize={12} fill="var(--text-2)">{s.label}</text>
            ))}
            <rect x={pad.left} y={pad.top} width={iw} height={ih} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
          </svg>
          {hover !== null && (
            <div className="chart-tooltip" style={{
              left: `${(x(hover) / W) * 100}%`, top: 8,
              transform: x(hover) > W * 0.6 ? 'translateX(calc(-100% - 10px))' : 'translateX(10px)',
            }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>{fmtDay(days[hover]!)}</div>
              {series.map((s) => (
                <div key={s.key} className="t-row">
                  <span className="row" style={{ gap: 6 }}><span className="dot" style={{ background: s.color }} />{s.label}</span>
                  <span>{s.values[hover]}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function niceStep(max: number): number {
  if (max <= 4) return 1;
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}
