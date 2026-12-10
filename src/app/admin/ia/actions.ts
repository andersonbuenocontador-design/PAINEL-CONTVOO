'use server';
import { exigirUsuario } from '@/lib/session';
import { executar } from '@/lib/actions-util';
import { definirIaEmpresas } from '@/lib/services/ia-acesso';
import { atenderInteresse, salvarCampanha } from '@/lib/services/ia-campanha';

const s = (fd: FormData, k: string) => String(fd.get(k) ?? '');
/** Volta para a lista com os mesmos filtros (só endereços desta tela). */
const voltar = (fd: FormData) => { const v = s(fd, 'voltar'); return v.startsWith('/admin/ia') ? v : '/admin/ia'; };
const msg = (n: number, ativa: boolean) => (n ? `Contvoo AI ${ativa ? 'ativado' : 'desativado'} para ${n} empresa${n > 1 ? 's' : ''}.` : `Nada mudou: ${ativa ? 'já estava ativo' : 'já estava desativado'}.`);

/** Liga ou desliga o módulo de uma empresa (botão da linha). */
export async function acaoIaUma(fd: FormData) {
  const u = await exigirUsuario('admin'); const ativa = s(fd, 'ativa') === '1'; const id = s(fd, 'empresaId');
  let n = 0; await executar(voltar(fd), 'Salvo.', async () => { n = await definirIaEmpresas(u, [id], ativa); });
}
/** Liga ou desliga para as empresas marcadas na lista. */
export async function acaoIaLote(fd: FormData) {
  const u = await exigirUsuario('admin'); const ativa = s(fd, 'ativa') === '1'; const ids = fd.getAll('ids').map(String);
  await executar(voltar(fd), msg(ids.length, ativa), async () => { await definirIaEmpresas(u, ids, ativa); });
}

/** Salva o texto, o preço e o liga/desliga da campanha que aparece no painel das empresas sem o módulo. */
export async function acaoSalvarCampanha(fd: FormData) {
  const u = await exigirUsuario('admin');
  await executar(voltar(fd), 'Campanha salva.', () => salvarCampanha(u, { ligada: s(fd, 'ligada') === '1', titulo: s(fd, 'titulo'), texto: s(fd, 'texto'), itens: s(fd, 'itens'), nota: s(fd, 'nota'), preco: s(fd, 'preco'), botao: s(fd, 'botao') }));
}
/** Marca um pedido de ativação como atendido sem ativar. */
export async function acaoAtenderInteresse(fd: FormData) {
  const u = await exigirUsuario('admin');
  await executar(voltar(fd), 'Pedido marcado como atendido.', () => atenderInteresse(u, Number(s(fd, 'id'))));
}
