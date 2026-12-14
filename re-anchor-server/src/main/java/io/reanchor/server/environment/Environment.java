package io.reanchor.server.environment;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;

@TableName("environment")
public class Environment {
    @TableId(type = IdType.INPUT)
    public String id;

    public String name;
    public String partitionKey;
    public String state;
}
