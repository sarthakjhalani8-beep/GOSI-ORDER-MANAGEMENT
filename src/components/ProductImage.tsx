import { useState } from 'react';
import { Gem, X, ZoomIn } from 'lucide-react';

interface ProductImageProps {
  src: string;
  alt: string;
  sizeClass?: string;
  zoomable?: boolean;
}

export function ProductImage({ src, alt, sizeClass = 'w-10 h-10', zoomable = false }: ProductImageProps) {
  const [failed, setFailed] = useState(false);
  const [zoomOpen, setZoomOpen] = useState(false);

  const valid = Boolean(src) && !failed;

  return (
    <>
      <div
        className={`relative shrink-0 overflow-hidden border border-neutral-200 bg-neutral-100 flex items-center justify-center rounded ${sizeClass} ${
          zoomable && valid ? 'cursor-zoom-in group' : ''
        }`}
        onClick={(e) => {
          if (zoomable && valid) {
            e.stopPropagation();
            setZoomOpen(true);
          }
        }}
      >
        {valid ? (
          <>
            <img
              src={src}
              alt={alt}
              referrerPolicy="no-referrer"
              onError={() => setFailed(true)}
              className="w-full h-full object-cover"
            />
            {zoomable && (
              <span className="absolute bottom-1 right-1 opacity-0 group-hover:opacity-100 transition-opacity bg-black/70 text-white p-1 rounded">
                <ZoomIn className="w-3.5 h-3.5" />
              </span>
            )}
          </>
        ) : (
          <div className="flex flex-col items-center justify-center text-neutral-400 p-1 text-center">
            <Gem className="w-4 h-4" />
          </div>
        )}
      </div>

      {zoomOpen && valid && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setZoomOpen(false)}
        >
          <div
            className="relative max-w-2xl w-full bg-white rounded-md border border-neutral-200 p-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 mb-2 border-b border-neutral-200">
              <span className="text-sm font-medium text-neutral-900 truncate">{alt}</span>
              <button
                type="button"
                onClick={() => setZoomOpen(false)}
                className="p-1.5 text-neutral-600 hover:text-neutral-900 rounded hover:bg-neutral-100"
                aria-label="Close zoom"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="w-full max-h-[75vh] overflow-auto flex items-center justify-center bg-neutral-50 rounded">
              <img
                src={src}
                alt={alt}
                referrerPolicy="no-referrer"
                className="max-h-[70vh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
