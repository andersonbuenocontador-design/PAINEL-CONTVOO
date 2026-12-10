import { exigirUsuario } from '@/lib/session';
import { iaAtivaDaEmpresa } from '@/lib/services/ia-acesso';
import { campanhaParaEmpresa } from '@/lib/services/ia-campanha';
import { AssistenteContvoo } from '../../AssistenteContvoo';

/** Telas do cliente por empresa: com o Contvoo AI ativo, o balão do robô abre o chat; sem o módulo, e com a campanha ligada, o robô apresenta o Contvoo AI. */
export default async function ClienteEmpresaLayout({ children, params }: { children: React.ReactNode; params: Promise<{ empresaId: string }> }) {
  const u = await exigirUsuario('cliente'); const { empresaId } = await params;
  if (await iaAtivaDaEmpresa(empresaId)) return (<>{children}<AssistenteContvoo empresaId={empresaId} /></>);
  const camp = await campanhaParaEmpresa(u, empresaId);
  return (<>{children}{camp && <AssistenteContvoo empresaId={empresaId} vitrine={camp} />}</>);
}
