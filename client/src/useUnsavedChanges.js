import { useEffect } from 'react';
import { hasAppleAttendance } from './appleAttendance';
import { isAndroidHr } from './hrNative';

export default function useUnsavedChanges(unsaved) {
  useEffect(() => {
    if (!unsaved || isAndroidHr || hasAppleAttendance()) return;
    function beforeUnload(event) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [unsaved]);
}
