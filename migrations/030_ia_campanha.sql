-- Campanha de venda do Contvoo AI dentro do painel do cliente: pedidos de ativação ("Quero ativar") das empresas sem o módulo.
-- O texto da campanha fica em configuracoes (chave ia_campanha). Um pedido em aberto por empresa.
CREATE TABLE ia_interesse (
  id bigserial PRIMARY KEY,
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  usuario_id uuid NOT NULL REFERENCES usuarios(id),
  origem text NOT NULL CHECK (origem IN ('painel','robo','conciliacao')),
  criado_em timestamptz NOT NULL DEFAULT now(),
  atendido_em timestamptz,
  atendido_por uuid REFERENCES usuarios(id)
);
CREATE UNIQUE INDEX ia_interesse_aberto_uq ON ia_interesse (empresa_id) WHERE atendido_em IS NULL;
