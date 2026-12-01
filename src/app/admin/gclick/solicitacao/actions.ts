'use server';
import { redirect } from 'next/navigation';
import { exigirUsuario } from '@/lib/session';
import { executar, mensagemDeErro, recarregar } from '@/lib/actions-util';
import { enviarPorGclick, enviarPorWhatsapp, salvarAgenda, salvarConfigSolicitacao, sondarBaixaV2, type Resultado } from '@/lib/services/gclick-solicitacao';

const s = (fd: FormData, k: string) => String(fd.get(k) ?? '');
const V = '/admin/gclick/solicitacao';
const comp = (fd: FormData) => (/^\d{4}-\d{2}$/.test(s(fd, 'competencia')) ? s(fd, 'competencia') : '');

export async function acaoSalvarConfigSolicitacao(fd: FormData) {
  const u = await exigirUsuario('admin');
  await executar(`${V}?competencia=${comp(fd)}#config`, 'Configuração salva.', () => salvarConfigSolicitacao(u, { sistema: s(fd, 'sistema'), usuario: s(fd, 'usuario'), tarefa: s(fd, 'tarefa'), motivoSemEmail: s(fd, 'motivoSemEmail'), codigoCheck: s(fd, 'codigoCheck'), codigoEnvio: s(fd, 'codigoEnvio'), mensagem: s(fd, 'mensagem') }));
}
const texto = (r: Resultado, oque: string) => `${r.enviados} ${oque}${r.marcados ? `, ${r.marcados} marcada(s) no G-Click (X em "Enviar para o cliente" + ✔)` : ''}${r.pulados ? `, ${r.pulados} já estavam enviados` : ''}${r.erros ? `, ${r.erros} com erro (${r.primeiroErro})` : ''}${r.naoTentadas ? `. Parei depois de ${r.erros} recusa(s) seguidas do G-Click: ${r.naoTentadas} tarefa(s) não foram tentadas e ficam para o próximo clique` : ''}.`;
async function lote(fd: FormData, fn: typeof enviarPorGclick, oque: string) {
  const u = await exigirUsuario('admin'); const c = comp(fd); let destino: string;
  try { const r = await fn(u, { competencia: c, teste: s(fd, 'teste') === '1' }); destino = `${V}?competencia=${c}&buscar=1&${r.erros && !r.enviados ? 'erro' : 'ok'}=${encodeURIComponent(texto(r, oque))}`; }
  catch (e) { destino = `${V}?competencia=${c}&buscar=1&erro=${encodeURIComponent(mensagemDeErro(e))}`; }
  recarregar(V); redirect(destino);
}
export async function acaoEnviarGclick(fd: FormData) { await lote(fd, enviarPorGclick, 'tarefa(s) com ✔ no G-Click (o G-Click manda o e-mail)'); }
export async function acaoEnviarWhatsapp(fd: FormData) { await lote(fd, enviarPorWhatsapp, 'mensagem(ns) enviada(s) pelo WhatsApp'); }
export async function acaoSalvarAgenda(fd: FormData) {
  const u = await exigirUsuario('admin'); const ativo = s(fd, 'ativo') === '1';
  await executar(`${V}?competencia=${comp(fd)}#agenda`, ativo ? 'Envio automático ligado.' : 'Envio automático desligado.', () =>
    salvarAgenda(u, { ativo, dia: Number(s(fd, 'dia')), hora: Number(s(fd, 'hora')), email: s(fd, 'email') === '1', whatsapp: s(fd, 'whatsapp') === '1' }));
}
export async function acaoSondarV2(fd: FormData) {
  const u = await exigirUsuario('admin');
  await executar(`${V}?competencia=${comp(fd)}#diag`, 'Teste da API de baixa feito: veja o resultado no Diagnóstico.', () => sondarBaixaV2(u, comp(fd), new Date(), s(fd, 'sistemaTeste')));
}
