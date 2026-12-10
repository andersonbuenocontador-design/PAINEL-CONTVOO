-- Contvoo AI também identifica quem pagou ou recebeu (cliente/fornecedor) pelo nome no extrato e já deixa cadastrado.
-- participantes.criado_por_ia: cadastro criado pela IA (o cliente pode trocar ou tirar); movimentacoes.participante_ia: o vínculo é sugestão da IA.
ALTER TABLE participantes ADD COLUMN criado_por_ia boolean NOT NULL DEFAULT false;
ALTER TABLE movimentacoes ADD COLUMN participante_ia boolean NOT NULL DEFAULT false;
-- agora a IA analisa todo lançamento ainda não revisado e que não veio do histórico do cliente (não só os sem categoria)
DROP INDEX IF EXISTS mov_ia_pend_idx;
CREATE INDEX mov_ia_pend_idx ON movimentacoes (empresa_id, competencia) WHERE NOT revisado AND NOT ia_ok;
