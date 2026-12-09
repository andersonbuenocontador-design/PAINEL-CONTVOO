import { exigirUsuario } from '@/lib/session';
import { iaLigada } from '@/lib/services/ia-conciliacao';
import { AssistenteContvoo } from '../../AssistenteContvoo';

/** Todas as telas do cliente por empresa ganham o assistente (balão do robozinho no canto), quando a chave do Claude está ligada. */
export default async function ClienteEmpresaLayout({ children, params }: { children: React.ReactNode; params: Promise<{ empresaId: string }> }) {
  await exigirUsuario('cliente'); const { empresaId } = await params;
  return (<>{children}{iaLigada() && <AssistenteContvoo empresaId={empresaId} />}</>);
}
