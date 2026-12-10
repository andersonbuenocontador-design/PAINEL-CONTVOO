-- Contvoo AI lê as notas e outros documentos que o cliente envia em "Outros documentos" (inclusive os de dentro de ZIP)
-- e usa os dados na conciliação: número da nota, fornecedor/cliente, valor, vencimentos. Não guarda o conteúdo do arquivo.
CREATE TABLE documentos_lidos (
  id bigserial PRIMARY KEY,
  empresa_id uuid NOT NULL REFERENCES empresas(id),
  avulso_id uuid NOT NULL REFERENCES documentos_avulsos(id),
  entrada text NOT NULL DEFAULT '',            -- nome do arquivo dentro do ZIP ('' = o próprio arquivo enviado)
  seq integer NOT NULL DEFAULT 0,              -- um arquivo pode ter mais de um documento (0 = o primeiro)
  competencia char(7) NOT NULL,
  status text NOT NULL CHECK (status IN ('pendente','ok','erro','ignorado')),
  detalhe text,
  tentativas integer NOT NULL DEFAULT 0,
  reservado_em timestamptz,
  tipo text CHECK (tipo IS NULL OR tipo IN ('nota_fiscal','recibo','fatura','boleto','outro')),
  numero text CHECK (numero IS NULL OR length(numero) <= 60),
  emitente_nome text, emitente_doc text,
  destinatario_nome text, destinatario_doc text,
  valor_centavos bigint,
  emissao date,
  parcelas jsonb NOT NULL DEFAULT '[]',        -- [{ "valor": centavos, "vencimento": "AAAA-MM-DD" | null }]
  resumo text,
  modelo text,
  lido_em timestamptz,
  UNIQUE (avulso_id, entrada, seq)
);
CREATE INDEX documentos_lidos_emp_comp_idx ON documentos_lidos (empresa_id, competencia, status);
-- nota do lançamento sugerida pela IA (vem de um documento lido); o cliente confere e pode trocar ou tirar
ALTER TABLE movimentacoes
  ADD COLUMN nota_ia boolean NOT NULL DEFAULT false,
  ADD COLUMN nota_documento_id bigint REFERENCES documentos_lidos(id) ON DELETE SET NULL;
