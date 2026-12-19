import { handleRelay } from '@/lib/relayHandler';

export async function POST(request: Request): Promise<Response> {
  return handleRelay(request, 'innerTxXdr');
}
