import { exigirUsuario } from '@/lib/session';
import { iaAtivaDaEmpresa } from '@/lib/services/ia-acesso';
import { AssistenteContvoo } from '../../AssistenteContvoo';

/** Todas as telas do cliente por empresa ganham o assistente (balão do robozinho no canto), quando o Contvoo AI está ativo para a empresa. */
export default async function ClienteEmpresaLayout({ children, params }: { children: React.ReactNode; params: Promise<{ empresaId: string }> }) {
  await exigirUsuario('cliente'); const { empresaId } = await params;
  return (<>{children}{(await iaAtivaDaEmpresa(empresaId)) && <AssistenteContvoo empresaId={empresaId} />}</>);
}
