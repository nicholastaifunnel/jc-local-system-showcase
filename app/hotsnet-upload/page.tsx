import { Suspense } from 'react';
import { Loading } from '@/components/ui';
import HotsnetUploadClient from './HotsnetUploadClient';

export default function HotsnetUploadPage() {
  return (
    <Suspense fallback={<Loading text="正在载入直播图片上传..." />}>
      <HotsnetUploadClient />
    </Suspense>
  );
}
