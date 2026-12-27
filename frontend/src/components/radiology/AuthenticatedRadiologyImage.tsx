import React, { useEffect, useState } from 'react';
import api from '../../services/api';
import { Image as ImageIcon, FileText } from 'lucide-react';

interface AuthenticatedRadiologyImageProps {
  url: string;
  alt: string;
  mimeType?: string;
  className?: string;
  style?: React.CSSProperties;
}

/**
 * Fetches a protected radiology image via the authenticated Axios client (Bearer JWT)
 * and renders it safely via an object URL.
 */
export const AuthenticatedRadiologyImage: React.FC<AuthenticatedRadiologyImageProps> = ({
  url,
  alt,
  mimeType,
  className = '',
  style,
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const isDicom =
    mimeType === 'application/dicom' ||
    url.toLowerCase().endsWith('.dcm') ||
    alt.toLowerCase().endsWith('.dcm');

  useEffect(() => {
    if (isDicom) {
      setLoading(false);
      return;
    }

    let active = true;
    let createdUrl: string | null = null;
    setLoading(true);
    setError(false);

    // Strip leading /api if Axios baseURL already ends with /api
    const cleanPath = url.startsWith('/api/') ? url.slice(4) : url;

    api
      .get(cleanPath, { responseType: 'blob' })
      .then((res) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(res.data);
        setObjectUrl(createdUrl);
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [url, isDicom]);

  if (isDicom) {
    return (
      <div className={`flex flex-col items-center justify-center bg-slate-900 text-slate-300 p-4 ${className}`}>
        <FileText className="w-8 h-8 text-sky-400 mb-1.5" />
        <span className="text-[11px] font-bold uppercase tracking-wider">DICOM Study File</span>
        <span className="text-[10px] text-slate-400 truncate max-w-full">{alt}</span>
      </div>
    );
  }

  if (loading) {
    return (
      <div className={`flex items-center justify-center bg-slate-900/90 text-slate-400 ${className}`}>
        <div className="w-5 h-5 border-2 border-sky-400 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (error || !objectUrl) {
    return (
      <div className={`flex flex-col items-center justify-center bg-slate-900/80 text-slate-400 p-3 ${className}`}>
        <ImageIcon className="w-6 h-6 mb-1 opacity-60" />
        <span className="text-[10px]">Image preview unavailable</span>
      </div>
    );
  }

  return <img src={objectUrl} alt={alt} className={className} style={style} />;
};

/**
 * Helper to open a protected PDF document in a new tab using Bearer JWT authentication.
 */
export async function openAuthenticatedPdf(apiPath: string, fallbackName = 'report.pdf'): Promise<void> {
  const cleanPath = apiPath.startsWith('/api/') ? apiPath.slice(4) : apiPath;
  const res = await api.get(cleanPath, { responseType: 'blob' });
  const blobUrl = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
  const win = window.open(blobUrl, '_blank', 'noopener,noreferrer');
  if (!win) {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = fallbackName;
    a.click();
  }
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
}
