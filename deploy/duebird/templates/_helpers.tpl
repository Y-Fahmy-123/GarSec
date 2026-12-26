{{/* Refuse to deploy by anything but a digest. This is the T-CICD-13 control:
     no mutable tag ever decides what production runs. */}}
{{- define "duebird.imageOf" -}}
{{- $name := index . 0 -}}
{{- $repo := (index . 1).repository -}}
{{- $digest := (index . 1).digest -}}
{{- if not $repo -}}
{{- fail (printf "%s.repository is required" $name) -}}
{{- end -}}
{{- if not $digest -}}
{{- fail (printf "%s.digest is required: deploy by digest, never a tag (T-CICD-13). Set %s.digest=sha256:..." $name $name) -}}
{{- end -}}
{{- if not (hasPrefix "sha256:" $digest) -}}
{{- fail (printf "%s.digest must be a sha256:... digest, not a tag (T-CICD-13)" $name) -}}
{{- end -}}
{{- printf "%s@%s" $repo $digest -}}
{{- end -}}

{{- define "duebird.image" -}}{{- include "duebird.imageOf" (list "image" .Values.image) -}}{{- end -}}

{{/* One environment variable from the duebird-app secret: (list "ENV_NAME" "secret-key") */}}
{{- define "duebird.secretEnv" -}}
- name: {{ index . 0 }}
  valueFrom: { secretKeyRef: { name: duebird-app, key: {{ index . 1 }} } }
{{- end -}}

{{- define "duebird.env" -}}
{{- $e := .Values.environment -}}
{{- if not (or (eq $e "staging") (eq $e "prod")) -}}
{{- fail "environment must be 'staging' or 'prod'" -}}
{{- end -}}
{{- $e -}}
{{- end -}}
