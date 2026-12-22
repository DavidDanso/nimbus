/**
 * Pure cloud/tool ecosystem inference and out-of-scope service leak detector
 * for the AI Quiz Lambda proxy (Prompt v2.0.0).
 *
 * Ensures questions stay strictly within what the learner actually studied today
 * and match the exact cloud provider or engineering tool (Azure vs AWS vs GCP vs Docker vs Linux vs CI/CD).
 */

function normalizeForMatch(text) {
  return ` ${String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}/+#.-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasTerm(haystackNorm, term) {
  const clean = term.toLowerCase().trim();
  if (!clean) return false;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(clean)}($|[^\\p{L}\\p{N}])`, 'u');
  return re.test(haystackNorm);
}

function hasAny(haystackNorm, terms) {
  return terms.some((t) => hasTerm(haystackNorm, t));
}

/**
 * Infers the exact cloud provider / tool ecosystem from topic title, skill tag, and learner notes
 * so the model never confuses e.g. Azure Virtual Machines with AWS EC2.
 */
export function inferEcosystemContext({ topic = '', skillTag = '', explanation = '', unclear = '' }) {
  const topicAndNotes = normalizeForMatch(`${topic} ${explanation} ${unclear}`);
  const skillNorm = normalizeForMatch(skillTag);
  const combined = normalizeForMatch(`${skillTag} ${topic} ${explanation} ${unclear}`);

  const azureStrong = [
    'azure', 'vnet', 'nsg', 'network security group', 'aks', 'app service',
    'resource group', 'entra', 'azure ad', 'blob storage', 'key vault',
    'bicep', 'arm template', 'azure devops', 'azure functions', 'azure firewall',
    'application gateway', 'expressroute',
  ];
  const awsStrong = [
    'aws', 'amazon web services', 'ec2', 's3', 'rds', 'dynamodb', 'cloudfront',
    'route 53', 'route53', 'eks', 'ecs', 'fargate', 'cloudformation', 'cloudwatch',
    'alb', 'nlb', 'elb', 'igw', 'internet gateway', 'nat gateway', 'transit gateway',
    'privatelink', 'nacl', 'sqs', 'sns', 'kms', 'ssm', 'ebs', 'efs', 'vpc peering',
    'aws lambda', 'lambda function', 'iam role', 'iam policy', 'security group',
  ];
  const gcpStrong = [
    'gcp', 'google cloud', 'compute engine', 'gke', 'cloud run', 'cloud sql',
    'bigquery', 'cloud storage', 'cloud nat', 'cloud armor', 'artifact registry',
    'pub/sub', 'pubsub',
  ];

  // 1. Explicit Azure service cues (including "Virtual Machines" when skill isn't explicitly AWS/GCP)
  if (
    hasAny(combined, azureStrong) ||
    (hasAny(topicAndNotes, ['virtual machine', 'virtual machines', 'azure vm', 'vm scale set', 'vmss']) &&
      !hasAny(skillNorm, ['aws', 'gcp', 'google cloud', 'linux', 'vmware', 'proxmox']))
  ) {
    return {
      ecosystem: 'Microsoft Azure',
      guidance:
        'Use Microsoft Azure terminology and architecture accurately (e.g., Azure Virtual Machines, VNets, NSGs, Resource Groups). Do NOT substitute AWS services like EC2 or AWS VPC.',
    };
  }

  // 2. Explicit GCP cues
  if (hasAny(combined, gcpStrong)) {
    return {
      ecosystem: 'Google Cloud (GCP)',
      guidance:
        'Use Google Cloud (GCP) terminology and architecture accurately. Do NOT substitute AWS or Azure service names.',
    };
  }

  // 3. Explicit AWS cues (or AWS VPC terminology when not Azure/GCP)
  if (
    hasAny(combined, awsStrong) ||
    (hasTerm(topicAndNotes, 'vpc') && !hasAny(combined, ['gcp', 'google cloud', 'azure']))
  ) {
    return {
      ecosystem: 'AWS',
      guidance:
        'Use AWS terminology and architecture accurately, staying strictly within the exact AWS components named by the learner.',
    };
  }

  // 4. Docker / Containers
  if (hasAny(combined, ['docker', 'dockerfile', 'docker compose', 'compose', 'containerd', 'image layer', 'buildx'])) {
    return {
      ecosystem: 'Docker & Containers',
      guidance:
        'Focus strictly on practical Docker / container engineering concepts named by the learner. Do NOT pull in Kubernetes or cloud-managed orchestrators unless explicitly logged.',
    };
  }

  // 5. Kubernetes
  if (hasAny(combined, ['kubernetes', 'k8s', 'kubectl', 'helm', 'pod', 'pods', 'ingress', 'statefulset', 'daemonset', 'configmap'])) {
    return {
      ecosystem: 'Kubernetes',
      guidance:
        'Focus strictly on Kubernetes concepts named by the learner. Do NOT assume a specific cloud vendor managed add-on unless explicitly logged.',
    };
  }

  // 6. Terraform / IaC
  if (hasAny(combined, ['terraform', 'opentofu', 'hcl', 'tfvars', 'ansible', 'packer', 'pulumi', 'iac', 'infrastructure as code'])) {
    return {
      ecosystem: 'Infrastructure as Code',
      guidance:
        'Focus strictly on the exact IaC concepts/tools logged by the learner (state, modules, providers, lifecycle, etc. only if studied).',
    };
  }

  // 7. CI/CD
  if (
    hasAny(combined, [
      'ci/cd', 'cicd', 'ci cd', 'github actions', 'gitlab ci', 'jenkins',
      'circleci', 'pipeline', 'pipelines', 'continuous integration', 'continuous delivery',
      'continuous deployment', 'argocd', 'workflow', 'workflows',
    ])
  ) {
    return {
      ecosystem: 'CI/CD',
      guidance:
        'Focus strictly on the CI/CD concepts and exact pipeline tool(s) named by the learner. Do NOT drag in unrelated orchestrators or cloud services not logged today.',
    };
  }

  // 8. Linux
  if (
    hasAny(combined, [
      'linux', 'ubuntu', 'rhel', 'debian', 'systemd', 'systemctl', 'chmod', 'chown',
      'iptables', 'nftables', 'ufw', 'bash', 'shell', 'cron', 'journalctl', 'ssh',
      'lvm', 'fstab', 'inode', 'filesystem', 'process', 'processes', 'cgroup',
    ])
  ) {
    return {
      ecosystem: 'Linux Systems',
      guidance:
        'Focus strictly on practical Linux administration/engineering concepts named by the learner. Keep questions vendor-neutral.',
    };
  }

  // 9. Vendor-neutral fallback guided by skillTag
  return {
    ecosystem: skillTag ? `${skillTag} (vendor-neutral unless specified)` : 'Cloud Engineering (vendor-neutral)',
    guidance:
      'Keep questions aligned with the learner\'s skill tag and exact topic title. Do NOT force AWS-specific services if the learner did not mention AWS.',
  };
}

/**
 * Curated list of neighboring infrastructure services/concepts that LLMs frequently
 * pull into scenario questions even when the learner has NOT studied them yet.
 *
 * Each entry has:
 *  - label: human-readable forbidden concept name reported back to the repair prompt
 *  - detect: terms that indicate the generated question relies on this concept
 *  - allowedIf: terms in the learner's logged day scope (topics + skillTags + notes) that legitimize it
 */
const NEIGHBOR_CONCEPT_GUARDS = [
  {
    label: 'NAT Gateway / NAT Instance',
    detect: ['nat gateway', 'nat gateways', 'nat instance', 'nat instances', 'cloud nat'],
    allowedIf: ['nat', 'nat gateway', 'nat gateways', 'nat instance', 'cloud nat'],
  },
  {
    label: 'Internet Gateway (IGW)',
    detect: ['internet gateway', 'internet gateways', 'igw'],
    allowedIf: ['internet gateway', 'internet gateways', 'igw'],
  },
  {
    label: 'Route Tables',
    detect: ['route table', 'route tables', 'routing table', 'routing tables'],
    allowedIf: ['route table', 'route tables', 'routing table', 'routing tables', 'routing', 'rtb'],
  },
  {
    label: 'Network ACL (NACL)',
    detect: ['network acl', 'network acls', 'nacl', 'nacls'],
    allowedIf: ['nacl', 'nacls', 'network acl', 'network acls'],
  },
  {
    label: 'Security Groups / NSG',
    detect: ['security group', 'security groups', 'network security group', 'nsg'],
    allowedIf: ['security group', 'security groups', 'sg', 'nsg', 'network security group', 'firewall'],
  },
  {
    label: 'Transit Gateway',
    detect: ['transit gateway', 'tgw'],
    allowedIf: ['transit gateway', 'tgw'],
  },
  {
    label: 'VPC Peering',
    detect: ['vpc peering', 'vnet peering'],
    allowedIf: ['peering', 'vpc peering', 'vnet peering'],
  },
  {
    label: 'VPC Endpoint / PrivateLink',
    detect: ['vpc endpoint', 'vpc endpoints', 'gateway endpoint', 'interface endpoint', 'privatelink', 'private link'],
    allowedIf: ['endpoint', 'vpc endpoint', 'privatelink', 'private link'],
  },
  {
    label: 'Bastion Host / Jump Box',
    detect: ['bastion host', 'bastion', 'jump box', 'jump host'],
    allowedIf: ['bastion', 'jump box', 'jump host', 'ssm'],
  },
  {
    label: 'VPN / Direct Connect / ExpressRoute',
    detect: ['site-to-site vpn', 'direct connect', 'expressroute', 'client vpn'],
    allowedIf: ['vpn', 'direct connect', 'expressroute', 'hybrid'],
  },
  {
    label: 'Load Balancer (ALB/NLB/ELB)',
    detect: ['application load balancer', 'network load balancer', 'elastic load balancer', 'alb', 'nlb', 'elb', 'azure load balancer'],
    allowedIf: ['load balancer', 'load balancing', 'alb', 'nlb', 'elb', 'ingress'],
  },
  {
    label: 'Auto Scaling',
    detect: ['auto scaling group', 'autoscaling', 'asg', 'vm scale set', 'vmss'],
    allowedIf: ['auto scaling', 'autoscaling', 'asg', 'scale set', 'vmss', 'scaling'],
  },
  {
    label: 'CloudFront / CDN',
    detect: ['cloudfront', 'azure front door', 'cdn'],
    allowedIf: ['cloudfront', 'front door', 'cdn', 'edge'],
  },
  {
    label: 'Route 53 / DNS Service',
    detect: ['route 53', 'route53', 'azure dns', 'cloud dns'],
    allowedIf: ['route 53', 'route53', 'dns'],
  },
  {
    label: 'Kubernetes / Helm / EKS / AKS / GKE',
    detect: ['kubernetes', 'k8s', 'helm', 'eks', 'aks', 'gke', 'kubectl', 'argocd', 'istio'],
    allowedIf: ['kubernetes', 'k8s', 'helm', 'eks', 'aks', 'gke', 'kubectl', 'argocd', 'istio', 'orchestration'],
  },
  {
    label: 'Docker Swarm',
    detect: ['docker swarm'],
    allowedIf: ['swarm', 'docker swarm'],
  },
  {
    label: 'Terraform / CloudFormation / Ansible',
    detect: ['terraform', 'cloudformation', 'ansible', 'pulumi', 'bicep'],
    allowedIf: ['terraform', 'opentofu', 'cloudformation', 'ansible', 'pulumi', 'bicep', 'iac', 'infrastructure as code'],
  },
  {
    label: 'Serverless Lambda / Functions',
    detect: ['aws lambda', 'lambda function', 'azure functions', 'cloud functions', 'api gateway'],
    allowedIf: ['lambda', 'serverless', 'azure functions', 'cloud functions', 'api gateway'],
  },
  {
    label: 'Managed Databases (RDS/DynamoDB/Aurora/Cloud SQL)',
    detect: ['rds', 'aurora', 'dynamodb', 'cloud sql', 'cosmos db', 'elasticache'],
    allowedIf: ['rds', 'aurora', 'dynamodb', 'cloud sql', 'cosmos', 'elasticache', 'database', 'sql', 'nosql'],
  },
  {
    label: 'Messaging (SQS/SNS/Kinesis/Kafka)',
    detect: ['sqs', 'sns', 'kinesis', 'kafka', 'eventbridge', 'service bus', 'pub/sub'],
    allowedIf: ['sqs', 'sns', 'kinesis', 'kafka', 'eventbridge', 'service bus', 'pub/sub', 'queue', 'messaging'],
  },
  {
    label: 'WAF / Shield',
    detect: ['aws waf', 'azure waf', 'cloud armor', 'aws shield'],
    allowedIf: ['waf', 'shield', 'cloud armor', 'ddos'],
  },
];

/**
 * Inspects generated questions and returns any entries that leaked unstudied
 * neighboring services/concepts not present anywhere in today's logged scope.
 */
export function findOutOfScopeQuestionLeaks(topicsPayload, dayScopeTexts = []) {
  const allowedNorm = normalizeForMatch(dayScopeTexts.join(' '));
  const leaks = [];

  for (const topicEntry of topicsPayload) {
    for (const q of topicEntry.questions) {
      const qNorm = normalizeForMatch(q.text);
      const leakedLabels = [];

      for (const guard of NEIGHBOR_CONCEPT_GUARDS) {
        if (hasAny(qNorm, guard.detect) && !hasAny(allowedNorm, guard.allowedIf)) {
          leakedLabels.push(guard.label);
        }
      }

      if (leakedLabels.length > 0) {
        leaks.push({
          topicKey: topicEntry.topicKey,
          question: q,
          leakedTerms: leakedLabels,
        });
      }
    }
  }

  return leaks;
}
