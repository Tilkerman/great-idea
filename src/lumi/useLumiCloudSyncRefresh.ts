import { useEffect, useRef } from 'react';

/** After cloud sync, reload the open Lumi screen without leaving it. */
export function useLumiCloudSyncRefresh(refresh: () => void) {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  useEffect(() => {
    const onSynced = () => {
      refreshRef.current();
    };
    window.addEventListener('tili-lumi-cloud-sync', onSynced);
    return () => window.removeEventListener('tili-lumi-cloud-sync', onSynced);
  }, []);
}
