import React, { useEffect, useRef, useState } from 'react';
import { RotateCcw, Maximize2, Check, X, AlertTriangle, Loader2 } from 'lucide-react';
import type { ReceiptQuad, Point2D } from '../services/receiptScannerEnhancer';
import { validateReceiptQuad } from '../services/receiptScannerEnhancer';

interface ReceiptCornerEditorProps {
  imageUrl: string;
  imgW: number;
  imgH: number;
  initialQuad: ReceiptQuad;
  hasAutoDetectedQuad: boolean;
  isRendering?: boolean;
  onAutoDetect: () => ReceiptQuad;
  onUseFullFrame: () => void;
  onApply: (quad: ReceiptQuad) => void;
  onCancel: () => void;
}

type CornerKey = keyof ReceiptQuad;

const CORNER_META: Array<{ key: CornerKey; label: string }> = [
  { key: 'tl', label: 'Kiri Atas' },
  { key: 'tr', label: 'Kanan Atas' },
  { key: 'br', label: 'Kanan Bawah' },
  { key: 'bl', label: 'Kiri Bawah' },
];

export const ReceiptCornerEditor: React.FC<ReceiptCornerEditorProps> = ({
  imageUrl,
  imgW,
  imgH,
  initialQuad,
  hasAutoDetectedQuad,
  isRendering = false,
  onAutoDetect,
  onUseFullFrame,
  onApply,
  onCancel,
}) => {
  const [quad, setQuad] = useState<ReceiptQuad>(initialQuad);
  const [draggingCorner, setDraggingCorner] = useState<CornerKey | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    setQuad(initialQuad);
    setDraggingCorner(null);
  }, [initialQuad]);

  const validation = validateReceiptQuad(quad, imgW, imgH, { allowFullFrame: true });
  const hitRadius = Math.max(22, Math.round(Math.min(imgW, imgH) * 0.065));
  const visualRadius = Math.max(9, Math.round(Math.min(imgW, imgH) * 0.022));
  const strokeWidth = Math.max(2, Math.round(Math.min(imgW, imgH) * 0.005));

  const clientPointToImagePoint = (clientX: number, clientY: number): Point2D | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = ((clientX - rect.left) / rect.width) * imgW;
    const y = ((clientY - rect.top) / rect.height) * imgH;
    return {
      x: Math.max(0, Math.min(imgW - 1, Math.round(x))),
      y: Math.max(0, Math.min(imgH - 1, Math.round(y))),
    };
  };

  const handlePointerDown = (corner: CornerKey, e: React.PointerEvent<SVGCircleElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingCorner(corner);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!draggingCorner) return;
    const pt = clientPointToImagePoint(e.clientX, e.clientY);
    if (!pt) return;
    setQuad((prev) => ({
      ...prev,
      [draggingCorner]: pt,
    }));
  };

  const handlePointerUp = () => {
    if (draggingCorner) {
      setDraggingCorner(null);
    }
  };

  const polygonPoints = `${quad.tl.x},${quad.tl.y} ${quad.tr.x},${quad.tr.y} ${quad.br.x},${quad.br.y} ${quad.bl.x},${quad.bl.y}`;
  const outerPath = `M0,0 H${imgW} V${imgH} H0 Z M${quad.tl.x},${quad.tl.y} L${quad.bl.x},${quad.bl.y} L${quad.br.x},${quad.br.y} L${quad.tr.x},${quad.tr.y} Z`;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="text-xs font-bold text-slate-800">
          Seret 4 sudut biru agar pas mengelilingi kertas struk:
        </div>
        <div className="flex items-center gap-1.5">
          {hasAutoDetectedQuad && (
            <button
              type="button"
              onClick={() => setQuad(onAutoDetect())}
              className="px-2.5 py-1 text-[11px] font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Auto Deteksi</span>
            </button>
          )}
          <button
            type="button"
            disabled={isRendering}
            onClick={onUseFullFrame}
            className="px-2.5 py-1 text-[11px] font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg inline-flex items-center gap-1 cursor-pointer"
          >
            <Maximize2 className="w-3 h-3" />
            <span>Full Frame</span>
          </button>
        </div>
      </div>

      {/* Exact aspect-matched canvas wrapper so SVG viewBox maps 1:1 to image pixels */}
      <div className="bg-slate-950 rounded-xl p-2 flex items-center justify-center overflow-hidden border border-slate-800">
        <div
          className="relative w-full max-h-[380px] select-none"
          style={{
            aspectRatio: `${imgW} / ${imgH}`,
            maxWidth: `min(100%, ${(380 * imgW) / Math.max(1, imgH)}px)`,
          }}
        >
          <img
            src={imageUrl}
            alt="Atur 4 sudut struk"
            draggable={false}
            className="w-full h-full object-fill rounded-lg pointer-events-none select-none block"
          />
          <svg
            ref={svgRef}
            viewBox={`0 0 ${imgW} ${imgH}`}
            className="absolute inset-0 w-full h-full touch-none"
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          >
            {/* Darkened outside region (even-odd fill rule) */}
            <path
              d={outerPath}
              fill="rgba(15, 23, 42, 0.52)"
              fillRule="evenodd"
              className="pointer-events-none"
            />
            {/* Quad selection border */}
            <polygon
              points={polygonPoints}
              fill="transparent"
              stroke={validation.valid ? '#38BDF8' : '#F43F5E'}
              strokeWidth={strokeWidth}
              strokeLinejoin="round"
              className="pointer-events-none"
            />

            {/* 4 draggable corner handles (>= 44px touch target) */}
            {CORNER_META.map(({ key, label }) => {
              const pt = quad[key];
              const isDragging = draggingCorner === key;
              return (
                <g key={key}>
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={visualRadius}
                    fill={isDragging ? '#0284C7' : '#FFFFFF'}
                    stroke={validation.valid ? '#0284C7' : '#E11D48'}
                    strokeWidth={strokeWidth * 1.15}
                    className="pointer-events-none"
                  />
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={Math.max(3, Math.round(visualRadius * 0.35))}
                    fill={isDragging ? '#FFFFFF' : '#0284C7'}
                    className="pointer-events-none"
                  />
                  <circle
                    aria-label={`Sudut ${label}`}
                    cx={pt.x}
                    cy={pt.y}
                    r={hitRadius}
                    fill="transparent"
                    className="cursor-grab active:cursor-grabbing"
                    onPointerDown={(e) => handlePointerDown(key, e)}
                  />
                </g>
              );
            })}
          </svg>

          {/* Precision magnifying loupe opposite the dragged corner */}
          {draggingCorner && (() => {
            const pt = quad[draggingCorner];
            const viewSpan = Math.max(40, Math.round(Math.min(imgW, imgH) * 0.22));
            const halfView = viewSpan * 0.5;
            const placeRight = draggingCorner === 'tl' || draggingCorner === 'bl';
            const cornerName = CORNER_META.find((c) => c.key === draggingCorner)?.label || '';
            return (
              <div
                className={`pointer-events-none absolute top-2 ${
                  placeRight ? 'right-2' : 'left-2'
                } z-20 rounded-xl overflow-hidden border-2 border-sky-400 shadow-lg bg-slate-950`}
              >
                <svg
                  viewBox={`${pt.x - halfView} ${pt.y - halfView} ${viewSpan} ${viewSpan}`}
                  className="w-20 h-20 block"
                >
                  <image
                    href={imageUrl}
                    x={0}
                    y={0}
                    width={imgW}
                    height={imgH}
                    preserveAspectRatio="none"
                  />
                  <line
                    x1={pt.x - halfView}
                    y1={pt.y}
                    x2={pt.x + halfView}
                    y2={pt.y}
                    stroke="#38BDF8"
                    strokeWidth={viewSpan * 0.018}
                    strokeOpacity={0.9}
                  />
                  <line
                    x1={pt.x}
                    y1={pt.y - halfView}
                    x2={pt.x}
                    y2={pt.y + halfView}
                    stroke="#38BDF8"
                    strokeWidth={viewSpan * 0.018}
                    strokeOpacity={0.9}
                  />
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={viewSpan * 0.055}
                    fill="none"
                    stroke="#FFFFFF"
                    strokeWidth={viewSpan * 0.02}
                  />
                </svg>
                <div className="bg-slate-950/90 text-[9px] font-bold text-sky-300 text-center py-0.5 px-1">
                  {cornerName}
                </div>
              </div>
            );
          })()}
        </div>
      </div>

      {!validation.valid && (
        <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-medium flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
          <span>Bentuk 4 sudut tidak valid atau saling menyilang. Geser sudut hingga membentuk segi empat wajar.</span>
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl inline-flex items-center gap-1 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
          <span>Batal</span>
        </button>
        <button
          type="button"
          disabled={!validation.valid || isRendering}
          onClick={() => onApply(quad)}
          className="px-4 py-1.5 bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5 shadow-xs cursor-pointer"
        >
          {isRendering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
          <span>Terapkan Sudut</span>
        </button>
      </div>
    </div>
  );
};
